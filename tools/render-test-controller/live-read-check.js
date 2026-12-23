'use strict';
const { parseSupplierJson } = require('../../supplier-json.cjs');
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
  try { data = raw ? parseSupplierJson(raw) : null; } catch { data = { nonJson: raw.slice(0, 500) }; }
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
  if (!Array.isArray(rows)) return { shape: data === null ? 'null' : typeof data };
  const counts = { availableTrue: 0, availableFalse: 0, availabilityOther: 0, missingPrice: 0 };
  const categories = new Map();
  const types = new Map();
  const currencyKeys = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.available === true) counts.availableTrue++;
    else if (row.available === false) counts.availableFalse++;
    else counts.availabilityOther++;
    if (row.price === undefined || row.price === null || row.price === '') counts.missingPrice++;
    for (const key of Object.keys(row)) if (/^currency(_code)?$/i.test(key)) currencyKeys.add(key);
    const category = String(row.category_name ?? '(blank)');
    categories.set(category, (categories.get(category) || 0) + 1);
    const type = String(row.product_type ?? '(blank)');
    types.set(type, (types.get(type) || 0) + 1);
  }
  const sampleFields = ['id','name','price','currency','currency_code','available','category_name','product_type','parent_id','base_price'];
  const sampleRows = rows.slice(0, 3).map(row => {
    const sample = {};
    if (row && typeof row === 'object') for (const key of sampleFields) if (Object.hasOwn(row, key)) sample[key] = row[key];
    return sample;
  });
  return {
    productCount: rows.length,
    sampleKeys: rows[0] && typeof rows[0] === 'object' ? Object.keys(rows[0]) : [],
    sampleRows,
    availabilityCounts: counts,
    currencyKeys,
    topCategories: [...categories.entries()].sort((a,b) => b[1]-a[1]).slice(0,15),
    productTypes: [...types.entries()].sort((a,b) => b[1]-a[1]).slice(0,15)
  };
}
(async () => {
  await get('profile');
  await get('products');
})().catch(error => { console.error('Read-only supplier check failed:', error.message); process.exit(1); });
