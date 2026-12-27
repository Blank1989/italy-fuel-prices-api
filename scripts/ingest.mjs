// Daily ingest: download MIMIT CSVs -> compact KV snapshot.
// Usage:
//   node scripts/ingest.mjs                # download fresh CSVs, write out/
//   node scripts/ingest.mjs --local        # use data/*.csv already downloaded
//   node scripts/ingest.mjs --upload       # also upload to KV via Cloudflare API
// Upload env: CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN (Workers KV Storage: Edit),
//             FUEL_KV_NAMESPACE_ID. No credentials are stored in this repo.
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { SOURCE, parseStations, parsePrices, buildSnapshot } from "../src/lib.js";

const args = new Set(process.argv.slice(2));
const root = new URL("..", import.meta.url).pathname;

async function getCsv(url, localName) {
  if (args.has("--local")) return readFile(`${root}data/${localName}`, "utf8");
  const r = await fetch(url, { headers: { "user-agent": "italy-fuel-prices-api ingest" } });
  if (!r.ok) throw new Error(`download failed ${r.status} ${url}`);
  const text = await r.text();
  await mkdir(`${root}data`, { recursive: true });
  await writeFile(`${root}data/${localName}`, text);
  return text;
}

const [stationsText, pricesText] = await Promise.all([
  getCsv(SOURCE.stationsUrl, "anagrafica_impianti_attivi.csv"),
  getCsv(SOURCE.pricesUrl, "prezzo_alle_8.csv"),
]);

const { extraction, stations, stats: stStats } = parseStations(stationsText);
const { stats: prStats } = parsePrices(pricesText, stations, extraction);
const meta = {
  extractionDate: extraction,
  ingestedAt: new Date().toISOString(),
  stationRows: stStats, priceRows: prStats,
};
const kv = buildSnapshot(stations, meta);

await mkdir(`${root}out`, { recursive: true });
const bulk = [...kv].map(([key, value]) => ({ key, value }));
await writeFile(`${root}out/kv-bulk.json`, JSON.stringify(bulk));
await writeFile(`${root}out/meta.json`, kv.get("meta"));
const totalBytes = bulk.reduce((n, e) => n + e.value.length, 0);
console.log(JSON.stringify({
  extractionDate: extraction, stations: stStats, prices: prStats,
  kvKeys: bulk.length, snapshotKB: Math.round(totalBytes / 1024),
  largestKeyKB: Math.round(Math.max(...bulk.map((e) => e.value.length)) / 1024),
}, null, 2));

if (args.has("--upload")) {
  const { CLOUDFLARE_ACCOUNT_ID: acct, CLOUDFLARE_API_TOKEN: token, FUEL_KV_NAMESPACE_ID: ns } = process.env;
  if (!acct || !token || !ns) throw new Error("missing CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN / FUEL_KV_NAMESPACE_ID");
  // Free-tier guard: KV allows only 1,000 writes/day and one snapshot is
  // ~322 keys, while two scheduled runs/day can both land after MIMIT
  // publishes. If KV already holds this extraction, skip the re-upload
  // (one read instead of ~322 writes). --force overrides; any read
  // failure falls through to the upload, so freshness is never blocked.
  if (!args.has("--force")) {
    try {
      const mr = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${acct}/storage/kv/namespaces/${ns}/values/meta`,
        { headers: { authorization: `Bearer ${token}` } });
      if (mr.ok) {
        const existing = await mr.json().catch(() => null);
        if (existing?.extractionDate === extraction) {
          console.log(`KV already holds extraction ${extraction}; skipping upload of ${bulk.length} keys`);
          process.exit(0);
        }
      }
    } catch { /* fall through to upload */ }
  }
  // Cloudflare KV bulk write: up to 10,000 pairs / 100 MB per request.
  const r = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${acct}/storage/kv/namespaces/${ns}/bulk`,
    { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(bulk) });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.success) throw new Error(`KV bulk upload failed: ${r.status} ${JSON.stringify(body.errors || body)}`);
  console.log(`uploaded ${bulk.length} keys to KV namespace ${ns}`);
}
