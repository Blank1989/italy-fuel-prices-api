# Italy Fuel Prices API

Fuel prices per single station in Italy — petrol, diesel, LPG, methane, HVO and
premium fuels — from the official **MIMIT** open data (Osservatorio prezzi
carburanti), refreshed daily. Search the cheapest station near coordinates, by
city/province, or get average prices per province/region.

> **Data & attribution.** Source: Ministero delle Imprese e del Made in Italy
> (MIMIT), dataset "Carburanti – Prezzi praticati e anagrafica degli impianti",
> licence **IODL 2.0**
> (https://www.mimit.gov.it/it/open-data/elenco-dataset/carburanti-prezzi-praticati-e-anagrafica-degli-impianti).
> Prices are those **in force at 08:00 on the day before publication**, as
> communicated by station operators — **not real-time**. Every price carries
> `priceUpdatedAt` (when the operator last communicated it) and `stale: true`
> when that is more than 7 days before the extraction date. Stale prices are
> excluded by default (`includeStale=1` to keep them) and never used in averages.

## Endpoints

Base URL (RapidAPI): `https://italy-fuel-prices-api.p.rapidapi.com`
Headers: `x-rapidapi-host`, `x-rapidapi-key`.

### `GET /nearby`
Cheapest stations near a point.
| Param | Required | Notes |
|---|---|---|
| `lat`, `lon` | yes | inside Italy |
| `radius` | no | km, default 10, max 50 |
| `fuel` | no | `petrol` `diesel` `lpg` `methane` `hvo` `lng` `premium_diesel` `premium_petrol` |
| `self` | no | `1` self-service only, `0` served only |
| `brand` | no | substring match, e.g. `Eni` |
| `type` | no | `road` or `motorway` |
| `sort` | no | `price` (default) or `distance` |
| `limit` | no | default 20, max 100 |
| `includeStale` | no | `1` to include stale prices |

### `GET /search`
Stations by `city=` (e.g. `Legnago`) or `province=` (2-letter code, e.g. `VR`),
with the same `fuel/self/brand/type/limit/includeStale` filters, sorted by price.

### `GET /averages`
Average/min/max price per fuel and service type. No params = national;
`province=VR` or `region=Veneto` for local averages. Fresh prices only.

### `GET /health`
Status, extraction date, published station count, endpoint list.

### Example response (`/nearby?lat=45.19&lon=11.31&radius=15&fuel=diesel&self=1`)
```json
{
  "data": {
    "count": 5, "radiusKm": 15, "sort": "price",
    "stations": [{
      "id": "…", "brand": "Pompe Bianche", "name": "…",
      "address": "VIA ZENATE, 37045", "city": "LEGNAGO", "province": "VR",
      "region": "Veneto", "lat": 45.16, "lon": 11.30, "type": "road",
      "distanceKm": 3.21,
      "prices": [{ "fuel": "diesel", "fuelName": "Gasolio", "price": 2.029,
                   "selfService": true, "priceUpdatedAt": "2026-12-18T09:45:57",
                   "stale": false }]
    }]
  },
  "meta": { "extractionDate": "2026-12-19", "pricesInForceAt": "2026-12-19T08:00:00",
            "publishedStations": 21631, "source": "…MIMIT…", "license": "IODL 2.0" }
}
```

## Examples

```bash
curl "https://italy-fuel-prices-api.p.rapidapi.com/nearby?lat=45.19&lon=11.31&radius=15&fuel=diesel&self=1" \
  -H "x-rapidapi-host: italy-fuel-prices-api.p.rapidapi.com" \
  -H "x-rapidapi-key: YOUR_RAPIDAPI_KEY"
```
```js
const r = await fetch(
  "https://italy-fuel-prices-api.p.rapidapi.com/nearby?lat=45.4642&lon=9.19&radius=10&fuel=petrol&self=1",
  { headers: { "x-rapidapi-host": "italy-fuel-prices-api.p.rapidapi.com",
               "x-rapidapi-key": process.env.RAPIDAPI_KEY } });
const { data } = await r.json();
console.log(data.stations[0]);
```
```python
import os, requests
r = requests.get("https://italy-fuel-prices-api.p.rapidapi.com/averages",
                 params={"province": "VR"},
                 headers={"x-rapidapi-host": "italy-fuel-prices-api.p.rapidapi.com",
                          "x-rapidapi-key": os.environ["RAPIDAPI_KEY"]})
print(r.json()["data"]["averages"]["diesel:self"])
```

## Architecture (zero cost)

```
MIMIT CSVs (daily ~07:45 UTC)                Cloudflare
anagrafica_impianti_attivi.csv 3.6 MB   ┌──────────────────────────────┐
prezzo_alle_8.csv              3.9 MB   │ Worker (read-only)           │
        │                               │  /nearby /search /averages   │
        ▼                               │  reads 1–9 KV partitions     │
GitHub Actions cron 08:30 UTC           └──────────────▲───────────────┘
scripts/ingest.mjs: parse, normalise,                  │ KV snapshot
partition, bulk-upload ────────────────────────────────┘
```

- **Why ingest is not in the Worker:** Workers Free allows **10 ms CPU per
  invocation** (HTTP and Cron). Parsing ~7.5 MB / 117k CSV rows takes far more.
  GitHub Actions (free on public repos) runs the same ingest code daily and
  bulk-uploads the snapshot to KV. The Worker's Cron Trigger is only a
  freshness watchdog. Alternative if ever on Workers Paid: move
  `parseStations/parsePrices/buildSnapshot` into `scheduled()`.
- **Snapshot partitions in KV** (322 keys, ~15.8 MB total, largest ~457 KB):
  `grid:<lat×2>_<lon×2>` 0.5° cells for `/nearby`, `prov:XX` for `/search`,
  plus `cities` index, precomputed `averages`, and `meta`. Stations are stored
  as compact arrays; only stations with ≥1 valid price are published
  (21,631 of 24,008 on 2026-12-19).
- **Free-tier budget:** KV writes 322/day (limit 1,000/day), KV reads 1–9 per
  API call (limit 100,000/day), storage ~16 MB (limit 1 GB), Worker requests
  100,000/day. No row-by-row writes anywhere.
- **Data cleaning:** pipe separator (since 10 Feb 2026); 116 rows with a
  spurious `gestori.prezzibenzina.it` field are repaired; placeholder prices
  (e.g. €0.100, €8.888) outside sane per-fuel ranges are dropped (15 rows);
  raw fuel names (56 variants) are normalised to 9 categories, original kept
  in `fuelName`.

## Local development & tests
```bash
node scripts/ingest.mjs          # download fresh MIMIT CSVs, build out/kv-bulk.json
node scripts/ingest.mjs --local  # reuse data/*.csv
node scripts/test.mjs            # real-data queries (Legnago example, averages)
npx wrangler dev                 # local Worker (needs KV id in wrangler.toml)
```

## Deploy (manual, once)
1. `npx wrangler login`
2. `npx wrangler kv namespace create FUEL_KV` → paste the id into `wrangler.toml`.
3. First data load: `CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_API_TOKEN=… FUEL_KV_NAMESPACE_ID=… node scripts/ingest.mjs --upload`
   (API token permission: *Workers KV Storage > Edit*), or
   `npx wrangler kv bulk put --namespace-id <id> out/kv-bulk.json`.
4. `npx wrangler deploy` → note the `*.workers.dev` URL.
5. Push this folder to a public GitHub repo, copy `.github/workflows/ingest.yml`
   to the repo root (adjust the script path if in a subfolder) and set the three
   repository secrets above. Daily ingest then runs at 08:30 UTC.
6. Create the RapidAPI listing pointing at the Worker URL (see `RAPIDAPI.md`),
   add endpoints `/nearby`, `/search`, `/averages`, `/health`, set pricing.
