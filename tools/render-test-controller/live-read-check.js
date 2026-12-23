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
function rowsFrom(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return null;
  for (const key of ['data', 'products', 'result']) if (Array.isArray(data[key])) return data[key];
  return null;
}
function shape(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}
function keyCounts(rows, field) {
  const counts = new Map();
  for (const row of rows) {
    const value = row && row[field];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const key of Object.keys(value)) counts.set(key, (counts.get(key) || 0) + 1);
    } else if (Array.isArray(value)) {
      counts.set('[array-items]', (counts.get('[array-items]') || 0) + 1);
      for (const item of value.slice(0, 3)) if (item && typeof item === 'object' && !Array.isArray(item)) {
        for (const key of Object.keys(item)) counts.set('[]:' + key, (counts.get('[]:' + key) || 0) + 1);
      }
    }
  }
  return [...counts.entries()].sort((a,b) => b[1]-a[1]).slice(0,40);
}
function inspectQuantity(row) {
  const params = row && row.params;
  const qtyValues = row && row.qty_values;
  const paramText = typeof params === 'string' ? params : '';
  const paramKeys = params && typeof params === 'object'
    ? (Array.isArray(params) ? params.flatMap(x => x && typeof x === 'object' ? Object.keys(x) : []) : Object.keys(params))
    : [];
  const allKeys = paramKeys.concat(qtyValues && typeof qtyValues === 'object'
    ? (Array.isArray(qtyValues) ? qtyValues.flatMap(x => x && typeof x === 'object' ? Object.keys(x) : []) : Object.keys(qtyValues))
    : []);
  const hasMin = /(^|[^a-z])(min|minimum|from|lower)([^a-z]|$)/i.test(allKeys.join(' ')) || /"(min|minimum|from|lower)"/i.test(paramText);
  const hasMax = /(^|[^a-z])(max|maximum|to|upper)([^a-z]|$)/i.test(allKeys.join(' ')) || /"(max|maximum|to|upper)"/i.test(paramText);
  const exactQty = allKeys.some(k => /^(qty|quantity|amount|count|value)$/i.test(k)) || /"(qty|quantity|amount|count)"\s*:\s*\d+/i.test(paramText);
  const hasQtyValues = Array.isArray(qtyValues) ? qtyValues.length > 0 : Boolean(qtyValues && typeof qtyValues === 'object' && Object.keys(qtyValues).length);
  let classification = 'unknown';
  if (hasMin && hasMax) classification = 'open-range-candidate';
  else if (hasQtyValues) classification = 'fixed-options-candidate';
  else if (exactQty) classification = 'fixed-quantity-candidate';
  return { classification, hasMin, hasMax, exactQty, hasQtyValues, paramsShape: shape(params), qtyValuesShape: shape(qtyValues), paramKeys: [...new Set(paramKeys)].slice(0,30) };
}
function sample(row) {
  return {
    id: row.id, name: row.name, price: row.price, base_price: row.base_price,
    product_type: row.product_type, category_name: row.category_name, parent_id: row.parent_id,
    params: row.params, qty_values: row.qty_values,
    quantityInspection: inspectQuantity(row)
  };
}
function summarize(path, data) {
  if (path === 'profile') {
    const obj = data && typeof data === 'object' ? (data.data || data.profile || data) : {};
    const out = {};
    if (obj && typeof obj === 'object') for (const key of Object.keys(obj)) {
      if (/name|account|balance|currency/i.test(key)) out[key] = obj[key];
    }
    return out;
  }
  const rows = rowsFrom(data);
  if (!rows) return { shape: shape(data) };
  const counts = { availableTrue: 0, availableFalse: 0, availabilityOther: 0, missingPrice: 0 };
  const types = new Map(), categories = new Map(), classifications = new Map(), paramShapes = new Map(), qtyShapes = new Map();
  const samplesByType = {}, samplesByClass = {};
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.available === true) counts.availableTrue++;
    else if (row.available === false) counts.availableFalse++;
    else counts.availabilityOther++;
    if (row.price === undefined || row.price === null || row.price === '') counts.missingPrice++;
    const type = String(row.product_type ?? '(blank)');
    types.set(type, (types.get(type) || 0) + 1);
    const category = String(row.category_name ?? '(blank)');
    categories.set(category, (categories.get(category) || 0) + 1);
    const q = inspectQuantity(row);
    classifications.set(q.classification, (classifications.get(q.classification) || 0) + 1);
    paramShapes.set(q.paramsShape, (paramShapes.get(q.paramsShape) || 0) + 1);
    qtyShapes.set(q.qtyValuesShape, (qtyShapes.get(q.qtyValuesShape) || 0) + 1);
    if (!samplesByType[type]) samplesByType[type] = [];
    if (samplesByType[type].length < 5) samplesByType[type].push(sample(row));
    if (!samplesByClass[q.classification]) samplesByClass[q.classification] = [];
    if (samplesByClass[q.classification].length < 5) samplesByClass[q.classification].push(sample(row));
  }
  return {
    productCount: rows.length,
    availabilityCounts: counts,
    productTypes: [...types.entries()].sort((a,b) => b[1]-a[1]),
    quantityClassificationCounts: [...classifications.entries()].sort((a,b) => b[1]-a[1]),
    paramsShapeCounts: [...paramShapes.entries()],
    qtyValuesShapeCounts: [...qtyShapes.entries()],
    paramsKeyFrequency: keyCounts(rows, 'params'),
    qtyValuesKeyFrequency: keyCounts(rows, 'qty_values'),
    topCategories: [...categories.entries()].sort((a,b) => b[1]-a[1]).slice(0,15),
    samplesByProductType: samplesByType,
    samplesByQuantityClassification: samplesByClass,
    note: 'Candidate classifications only; inspect raw params and qty_values before treating any product as definitively open or fixed. No supplier write, purchase, or shipping request is made.'
  };
}
(async () => {
  await get('profile');
  await get('products');
})().catch(error => { console.error('Read-only supplier check failed:', error.message); process.exit(1); });
