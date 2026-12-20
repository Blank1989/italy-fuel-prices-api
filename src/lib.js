// Italy Fuel Prices API — shared pure logic (Node ingest + Cloudflare Worker).
// Data: MIMIT open data (IODL 2.0), pipe-separated CSV since 10 Feb 2026.

export const SOURCE = {
  name: "Ministero delle Imprese e del Made in Italy (MIMIT) — Osservatorio prezzi carburanti",
  license: "IODL 2.0",
  page: "https://www.mimit.gov.it/it/open-data/elenco-dataset/carburanti-prezzi-praticati-e-anagrafica-degli-impianti",
  stationsUrl: "https://www.mimit.gov.it/images/exportCSV/anagrafica_impianti_attivi.csv",
  pricesUrl: "https://www.mimit.gov.it/images/exportCSV/prezzo_alle_8.csv",
  note: "Prices in force at 08:00 on the day before publication, as communicated by station operators. Not real-time.",
};

export const STALE_DAYS = 7; // price communicated >7 days before extraction => stale

// Normalised fuel categories. Raw MIMIT descriptions are kept in `fuelName`.
export function fuelCategory(raw) {
  const s = (raw || "").toLowerCase().trim();
  if (s === "benzina") return "petrol";
  if (s === "gasolio") return "diesel";
  if (s === "gpl") return "lpg";
  if (s === "metano") return "methane";
  if (s === "gnl" || s === "l-gnc") return "lng";
  if (s.includes("hvo") || s === "revo" || s === "rehvo") return "hvo";
  if (s.includes("diesel") || s.includes("gasolio")) return "premium_diesel";
  if (s.includes("benzina") || s.includes("super") || s.includes("v-power") || s.includes("perform") || s === "f101" || s === "f-101")
    return "premium_petrol";
  return "other";
}
export const FUEL_CATEGORIES = ["petrol", "diesel", "lpg", "methane", "hvo", "lng", "premium_diesel", "premium_petrol", "other"];

// Sane price ranges (EUR/litre, EUR/kg for methane) used to drop placeholder
// values such as 0.100 or 8.888 present in the raw feed.
const SANE = {
  petrol: [0.8, 3.5], diesel: [0.8, 3.5], premium_petrol: [0.8, 4.5],
  premium_diesel: [0.8, 4.5], hvo: [0.8, 4.0], lpg: [0.3, 2.5],
  methane: [0.4, 4.5], lng: [0.4, 4.5], other: [0.3, 5.0],
};
export const isSanePrice = (cat, p) => {
  const r = SANE[cat] || SANE.other;
  return Number.isFinite(p) && p >= r[0] && p <= r[1];
};

// Province code -> region (for /averages?region=)
export const PROVINCE_REGION = {
  AG:"Sicilia",AL:"Piemonte",AN:"Marche",AO:"Valle d'Aosta",AP:"Marche",AQ:"Abruzzo",AR:"Toscana",AT:"Piemonte",AV:"Campania",
  BA:"Puglia",BG:"Lombardia",BI:"Piemonte",BL:"Veneto",BN:"Campania",BO:"Emilia-Romagna",BR:"Puglia",BS:"Lombardia",BT:"Puglia",BZ:"Trentino-Alto Adige",
  CA:"Sardegna",CB:"Molise",CE:"Campania",CH:"Abruzzo",CL:"Sicilia",CN:"Piemonte",CO:"Lombardia",CR:"Lombardia",CS:"Calabria",CT:"Sicilia",CZ:"Calabria",
  EN:"Sicilia",FC:"Emilia-Romagna",FE:"Emilia-Romagna",FG:"Puglia",FI:"Toscana",FM:"Marche",FR:"Lazio",GE:"Liguria",GO:"Friuli-Venezia Giulia",GR:"Toscana",
  IM:"Liguria",IS:"Molise",KR:"Calabria",LC:"Lombardia",LE:"Puglia",LI:"Toscana",LO:"Lombardia",LT:"Lazio",LU:"Toscana",
  MB:"Lombardia",MC:"Marche",ME:"Sicilia",MI:"Lombardia",MN:"Lombardia",MO:"Emilia-Romagna",MS:"Toscana",MT:"Basilicata",
  NA:"Campania",NO:"Piemonte",NU:"Sardegna",OR:"Sardegna",PA:"Sicilia",PC:"Emilia-Romagna",PD:"Veneto",PE:"Abruzzo",PG:"Umbria",PI:"Toscana",PN:"Friuli-Venezia Giulia",PO:"Toscana",PR:"Emilia-Romagna",PT:"Toscana",PU:"Marche",PV:"Lombardia",PZ:"Basilicata",
  RA:"Emilia-Romagna",RC:"Calabria",RE:"Emilia-Romagna",RG:"Sicilia",RI:"Lazio",RM:"Lazio",RN:"Emilia-Romagna",RO:"Veneto",
  SA:"Campania",SI:"Toscana",SO:"Lombardia",SP:"Liguria",SR:"Sicilia",SS:"Sardegna",SU:"Sardegna",SV:"Liguria",
  TA:"Puglia",TE:"Abruzzo",TN:"Trentino-Alto Adige",TO:"Piemonte",TP:"Sicilia",TR:"Umbria",TS:"Friuli-Venezia Giulia",TV:"Veneto",
  UD:"Friuli-Venezia Giulia",VA:"Lombardia",VB:"Piemonte",VC:"Piemonte",VE:"Veneto",VI:"Veneto",VR:"Veneto",VT:"Lazio",VV:"Calabria",
};

export const normCity = (s) =>
  (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Grid partition: 0.5° x 0.5° cells (~55km x ~40km in Italy).
export const gridKey = (lat, lon) => `grid:${Math.floor(lat * 2)}_${Math.floor(lon * 2)}`;
export function gridKeysForBbox(minLat, maxLat, minLon, maxLon) {
  const keys = [];
  for (let a = Math.floor(minLat * 2); a <= Math.floor(maxLat * 2); a++)
    for (let b = Math.floor(minLon * 2); b <= Math.floor(maxLon * 2); b++) keys.push(`grid:${a}_${b}`);
  return keys;
}

export const haversineKm = (lat1, lon1, lat2, lon2) => {
  const R = 6371, d = Math.PI / 180;
  const h = Math.sin(((lat2 - lat1) * d) / 2) ** 2 +
    Math.cos(lat1 * d) * Math.cos(lat2 * d) * Math.sin(((lon2 - lon1) * d) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const parseDtComu = (s) => { // "18/12/2026 20:00:06" -> ISO
  const m = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/.exec((s || "").trim());
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}T${m[4] || "00"}:${m[5] || "00"}:${m[6] || "00"}`;
};

// Parse stations CSV text. First line: "Estrazione del YYYY-MM-DD".
// Robust to the ~120 shifted rows containing an extra "gestori.prezzibenzina.it"
// field: fields are recovered from the right (lon, lat, province code).
export function parseStations(text) {
  const lines = text.split(/\r?\n/);
  const extraction = (/Estrazione del\s+(\d{4}-\d{2}-\d{2})/.exec(lines[0] || "") || [])[1] || null;
  const stations = new Map();
  let shifted = 0, invalid = 0;
  for (let i = 2; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let f = line.split("|");
    if (f.length > 10) { // spurious "gestori.prezzibenzina.it" field(s) injected in the feed
      shifted++;
      f = f.filter((x) => x.trim() !== "gestori.prezzibenzina.it");
      if (f.length > 10) f = f.filter((x, i) => i === 0 || x.trim() !== "");
      if (f.length > 10) f = [f[0], ...f.slice(f.length - 9)];
    }
    if (f.length < 10) { invalid++; continue; }
    const [id, operator, brand, type, name, address, city, province, latS, lonS] = f.map((x) => x.trim());
    const lat = parseFloat(latS), lon = parseFloat(lonS);
    if (!id || !/^[A-Z]{2}$/.test(province)) { invalid++; continue; }
    stations.set(id, {
      id, brand, operator, name, address, city, province,
      region: PROVINCE_REGION[province] || null,
      type: type === "Autostradale" ? "motorway" : "road",
      lat: Number.isFinite(lat) && lat !== 0 ? lat : null,
      lon: Number.isFinite(lon) && lon !== 0 ? lon : null,
      prices: [],
    });
  }
  return { extraction, stations, stats: { rows: lines.length - 2, shifted, invalid } };
}

export function parsePrices(text, stations, extraction) {
  const lines = text.split(/\r?\n/);
  const ext = (/Estrazione del\s+(\d{4}-\d{2}-\d{2})/.exec(lines[0] || "") || [])[1] || extraction;
  const extMs = ext ? Date.parse(ext + "T08:00:00Z") : Date.now();
  let rows = 0, kept = 0, droppedOutlier = 0, droppedNoStation = 0;
  for (let i = 2; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    rows++;
    const [id, fuelName, priceS, isSelfS, dtComu] = line.split("|").map((x) => x.trim());
    const st = stations.get(id);
    if (!st) { droppedNoStation++; continue; }
    const price = parseFloat(priceS);
    const category = fuelCategory(fuelName);
    if (!isSanePrice(category, price)) { droppedOutlier++; continue; }
    const updatedAt = parseDtComu(dtComu);
    const stale = updatedAt ? extMs - Date.parse(updatedAt) > STALE_DAYS * 864e5 : true;
    st.prices.push({ fuel: category, fuelName, price, selfService: isSelfS === "1", priceUpdatedAt: updatedAt, stale });
    kept++;
  }
  return { extraction: ext, stats: { rows, kept, droppedOutlier, droppedNoStation } };
}

// Compact station encoding for KV partitions (arrays, short keys by position):
// [id, brand, name, address, city, province, lat, lon, type, [[fuel, fuelName, price, self01, updatedAt, stale01],...]]
export const encodeStation = (s) => [
  s.id, s.brand, s.name, s.address, s.city, s.province, s.lat, s.lon, s.type,
  s.prices.map((p) => [p.fuel, p.fuelName, p.price, p.selfService ? 1 : 0, p.priceUpdatedAt, p.stale ? 1 : 0]),
];
export const decodeStation = (a) => ({
  id: a[0], brand: a[1], name: a[2], address: a[3], city: a[4], province: a[5],
  region: PROVINCE_REGION[a[5]] || null, lat: a[6], lon: a[7], type: a[8],
  prices: a[9].map((p) => ({ fuel: p[0], fuelName: p[1], price: p[2], selfService: !!p[3], priceUpdatedAt: p[4], stale: !!p[5] })),
});

// Build all KV entries: meta, grid:*, prov:*, cities, averages.
// Only stations with at least one kept price are published.
export function buildSnapshot(stations, meta) {
  const kv = new Map();
  const grid = new Map(), prov = new Map(), cities = new Map();
  const avgAcc = new Map(); // scope|fuel|self -> {sum,n,min,max}
  const addAvg = (scope, p) => {
    if (p.stale) return; // averages only from fresh prices
    const k = `${scope}|${p.fuel}|${p.selfService ? 1 : 0}`;
    const a = avgAcc.get(k) || { sum: 0, n: 0, min: Infinity, max: -Infinity };
    a.sum += p.price; a.n++; a.min = Math.min(a.min, p.price); a.max = Math.max(a.max, p.price);
    avgAcc.set(k, a);
  };
  let published = 0;
  for (const s of stations.values()) {
    if (!s.prices.length) continue;
    published++;
    const enc = encodeStation(s);
    if (s.lat != null && s.lon != null) {
      const g = gridKey(s.lat, s.lon);
      if (!grid.has(g)) grid.set(g, []);
      grid.get(g).push(enc);
    }
    if (!prov.has(s.province)) prov.set(s.province, []);
    prov.get(s.province).push(enc);
    const nc = normCity(s.city);
    if (!cities.has(nc)) cities.set(nc, new Set());
    cities.get(nc).add(s.province);
    for (const p of s.prices) {
      addAvg(`prov:${s.province}`, p);
      if (s.region) addAvg(`region:${s.region}`, p);
      addAvg("national", p);
    }
  }
  for (const [k, v] of grid) kv.set(k, JSON.stringify(v));
  for (const [k, v] of prov) kv.set(`prov:${k}`, JSON.stringify(v));
  kv.set("cities", JSON.stringify(Object.fromEntries([...cities].map(([k, v]) => [k, [...v]]))));
  const averages = {};
  for (const [k, a] of avgAcc) {
    const [scope, fuel, self] = k.split("|");
    (averages[scope] ||= {})[`${fuel}:${self === "1" ? "self" : "served"}`] = {
      avg: +(a.sum / a.n).toFixed(3), min: a.min, max: a.max, stations: a.n,
    };
  }
  kv.set("averages", JSON.stringify(averages));
  kv.set("meta", JSON.stringify({ ...meta, publishedStations: published, partitions: kv.size + 1 }));
  return kv;
}

// ---- Query helpers (operate on decoded stations) ----
function filterPrices(st, { fuel, self, brand, type, includeStale }) {
  if (brand && !st.brand.toLowerCase().includes(brand.toLowerCase())) return null;
  if (type && st.type !== type) return null;
  const prices = st.prices.filter((p) =>
    (!fuel || p.fuel === fuel) &&
    (self === undefined || p.selfService === self) &&
    (includeStale || !p.stale));
  return prices.length ? { ...st, prices } : null;
}
const bestPrice = (st) => Math.min(...st.prices.map((p) => p.price));

export function queryNearby(stations, { lat, lon, radiusKm = 10, fuel, self, brand, type, sort = "price", limit = 20, includeStale = false }) {
  const out = [];
  for (const raw of stations) {
    const st = decodeStation(raw);
    if (st.lat == null) continue;
    const distanceKm = haversineKm(lat, lon, st.lat, st.lon);
    if (distanceKm > radiusKm) continue;
    const f = filterPrices(st, { fuel, self, brand, type, includeStale });
    if (f) out.push({ ...f, distanceKm: +distanceKm.toFixed(2) });
  }
  out.sort(sort === "distance"
    ? (a, b) => a.distanceKm - b.distanceKm || bestPrice(a) - bestPrice(b)
    : (a, b) => bestPrice(a) - bestPrice(b) || a.distanceKm - b.distanceKm);
  return out.slice(0, limit);
}

export function querySearch(stations, { city, fuel, self, brand, type, sort = "price", limit = 50, includeStale = false }) {
  const nc = city ? normCity(city) : null;
  const out = [];
  for (const raw of stations) {
    const st = decodeStation(raw);
    if (nc && normCity(st.city) !== nc) continue;
    const f = filterPrices(st, { fuel, self, brand, type, includeStale });
    if (f) out.push(f);
  }
  out.sort((a, b) => bestPrice(a) - bestPrice(b));
  return out.slice(0, limit);
}
