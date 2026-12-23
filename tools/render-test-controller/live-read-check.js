'use strict';
const token = process.env.ALAYHAMCELL_API_TOKEN;
if (!token) { console.error('ALAYHAMCELL_API_TOKEN is missing'); process.exit(2); }
const base = 'https://api.alayhamcell.net/client/api/';
async function get(path) {
  const response = await fetch(base + path, {
    method: 'GET',
    headers: { 'api-token': token, accept: 'application/json' },
    signal: AbortSignal.timeout(20000)
  });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = { nonJson: raw.slice(0, 500) }; }
  console.log(JSON.stringify({ endpoint: path, status: response.status, topLevelKeys: data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data) : [], dataSummary: summarize(path, data) }));
  if (!response.ok) process.exitCode = 1;
}
function summarize(path, data) {
  if (path === 'profile') {
    const obj = data && typeof data === 'object' ? (data.data || data.profile || data) : {};
    const out = {};
    if (obj && typeof obj === 'object') {
      for (const key of Object.keys(obj)) {
        if (/name|account|balance|currency/i.test(key)) out[key] = obj[key];
      }
    }
    return out;
  }
  const rows = Array.isArray(data) ? data : data && (data.data || data.products || data.result);
  if (Array.isArray(rows)) return { productCount: rows.length, sampleKeys: rows[0] && typeof rows[0] === 'object' ? Object.keys(rows[0]) : [] };
  return { shape: data === null ? 'null' : typeof data };
}
(async () => {
  await get('profile');
  await get('products');
})().catch(error => { console.error('Read-only supplier check failed:', error.message); process.exit(1); });
