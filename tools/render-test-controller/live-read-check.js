'use strict';
const { assessTurkcellCatalogLineTypes, assessTurkcellFirsatPriceLadder, isExcludedCarrierProduct } = require('../../catalog-discovery');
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
  if (!response.ok) {
    console.log(JSON.stringify({ endpoint: path, status: response.status, error: 'read_only_get_failed' }));
    process.exitCode = 1;
    return null;
  }
  return data;
}
function unwrapProducts(data) {
  if (Array.isArray(data)) return data;
  for (const candidate of [data?.data, data?.products, data?.result, data?.items]) {
    if (Array.isArray(candidate)) return candidate;
    if (candidate && typeof candidate === 'object') {
      for (const nested of [candidate.products, candidate.items, candidate.data, candidate.result]) {
        if (Array.isArray(nested)) return nested;
      }
    }
  }
  return null;
}
function pick(product) {
  const out = {};
  for (const key of ['id','product_id','name','nameAr','category','category_name','parent_id','category_id','price','supplierPrice','supplier_price','currency','currency_code','price_currency','qty_values','qtyValues','product_type','productType','params','description','available','status']) {
    if (product && Object.prototype.hasOwnProperty.call(product, key)) out[key] = product[key];
  }
  return out;
}
function normalize(value) {
  return String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase('en').replace(/\s+/g, ' ');
}
function auditCatalog(sourceRows) {
  const excludedCarrierRows = sourceRows.filter(isExcludedCarrierProduct);
  const rows = sourceRows.filter(p => !isExcludedCarrierProduct(p));
  const excludedCarrierCategories = [...new Set(excludedCarrierRows.map(p =>
    String(p?.category_name ?? p?.categor_name ?? p?.category ?? p?.categoryName ?? '(empty)')
  ))].sort();
  const proxyPattern = /proxy|vpn|socks|residential|datacenter|data.?center|rotating|http.?proxy|بروكسي|بروكسى|في\s*بي\s*ان|فِي\s*بِي\s*إِن|پروکسی/i;
  const proxyMatches = [];
  const categories = new Map();
  const currencyFields = new Map();
  const priceFieldCounts = new Map();
  const exactGroups = new Map();
  const nameGroups = new Map();
  const comparableGroups = new Map();
  let priced = 0;
  let missingCurrency = 0;
  for (const p of rows) {
    const name = p?.name ?? p?.title ?? '';
    const category = p?.category_name ?? p?.category ?? p?.categoryName ?? '';
    const categoryKey = String(category || '(empty)');
    categories.set(categoryKey, (categories.get(categoryKey) || 0) + 1);
    const searchable = [name, p?.nameAr, category, p?.description, p?.params, p?.product_type].map(x => typeof x === 'string' ? x : JSON.stringify(x ?? '')).join(' ');
    if (proxyPattern.test(searchable) && proxyMatches.length < 150) proxyMatches.push(pick(p));
    const priceKey = ['price','supplierPrice','supplier_price'].find(k => p?.[k] !== undefined && p?.[k] !== null && p?.[k] !== '');
    if (priceKey) { priced++; priceFieldCounts.set(priceKey, (priceFieldCounts.get(priceKey) || 0) + 1); }
    const currencyKey = ['currency','currency_code','price_currency'].find(k => p?.[k] !== undefined && p?.[k] !== null && p?.[k] !== '');
    const currencyValue = currencyKey ? String(p[currencyKey]) : '';
    if (!currencyValue) missingCurrency++;
    else currencyFields.set(currencyValue, (currencyFields.get(currencyValue) || 0) + 1);
    const qty = p?.qty_values ?? p?.qtyValues ?? null;
    const type = p?.product_type ?? p?.productType ?? '';
    const normalizedName = normalize(name);
    if (normalizedName) {
      if (!nameGroups.has(normalizedName)) nameGroups.set(normalizedName, []);
      nameGroups.get(normalizedName).push(p);
      const signature = [normalizedName, String(p?.[priceKey] ?? ''), JSON.stringify(qty), String(type)].join('|');
      if (!exactGroups.has(signature)) exactGroups.set(signature, []);
      exactGroups.get(signature).push(p);
      const comparableKey = [normalizedName, JSON.stringify(qty), String(type)].join('|');
      if (!comparableGroups.has(comparableKey)) comparableGroups.set(comparableKey, []);
      comparableGroups.get(comparableKey).push(p);
    }
  }
  const exactDuplicateGroups = [...exactGroups.values()]
    .filter(group => group.length > 1 && new Set(group.map(p => String(p?.id ?? p?.product_id ?? ''))).size > 1);
  const duplicateCandidates = exactDuplicateGroups.slice(0, 25).map(group => group.map(pick));
  const sameNameGroups = [...nameGroups.values()].filter(group => group.length > 1);
  const sameNameVariants = sameNameGroups.slice(0, 20).map(group => group.map(pick));
  const priceVariantGroups = [...comparableGroups.values()]
    .filter(group => group.length > 1 && new Set(group.map(p => String(p?.price ?? p?.supplierPrice ?? p?.supplier_price ?? ''))).size > 1)
    .map(group => {
      const values = group.map(p => Number(p?.price ?? p?.supplierPrice ?? p?.supplier_price)).filter(n => Number.isFinite(n) && n > 0);
      return { group, min: Math.min(...values), max: Math.max(...values), ratio: Math.max(...values) / Math.min(...values) };
    })
    .sort((a,b) => b.ratio-a.ratio);
  const prices = rows.map(p => Number(p?.price ?? p?.supplierPrice ?? p?.supplier_price)).filter(n => Number.isFinite(n) && n > 0).sort((a,b) => a-b);
  const largestPrices = [...rows]
    .map(p => ({ product: p, price: Number(p?.price ?? p?.supplierPrice ?? p?.supplier_price) }))
    .filter(x => Number.isFinite(x.price) && x.price > 0)
    .sort((a,b) => b.price-a.price)
    .slice(0, 25)
    .map(x => ({ ...pick(x.product), rawPriceMagnitude: x.price }));
  const focusIds = new Set([
    '4891','5078','5079','5080',
    '2858','569','4278','2857','568','4277',
    '3448','2028','3584','2164','1241','2163','1219','3583',
    '5639','6371','1333','3350','6431','1930','1389',
    '6427','1895','3315','1366','1877','6320','5828','3297','906',
    '6221','1614','538','4145','78','2725','548','4147','2727',
    '6151','3111','809','5450','4531','3441','2021'
  ]);
  const focusProducts = rows
    .filter(p => focusIds.has(String(p?.id ?? p?.product_id ?? '')))
    .map(pick);
  const anomalyParentGroups = [...focusProducts.reduce((groups, product) => {
    const parentId = String(product?.parent_id ?? '(missing)');
    if (!groups.has(parentId)) groups.set(parentId, []);
    groups.get(parentId).push(product);
    return groups;
  }, new Map()).entries()].map(([parentId, products]) => ({
    parentId,
    count: products.length,
    categories: [...new Set(products.map(p => String(p?.category_name ?? p?.category ?? '(empty)')))],
    products
  }));
  const turkcellRawProducts = rows
    .filter(p => /turkcell|تركسل|تركسيل/i.test([p?.name, p?.title, p?.category_name, p?.category, p?.description, p?.product_type, JSON.stringify(p?.params ?? '')].map(x => typeof x === 'string' ? x : String(x ?? '')).join(' ')));
  const turkcellLineTypeAssessments = assessTurkcellCatalogLineTypes(turkcellRawProducts);
  const turkcellProducts = turkcellRawProducts
    .map((p, index) => ({ ...pick(p), lineTypeAssessment: turkcellLineTypeAssessments[index] }));
  const turkcellLineTypeCounts = turkcellProducts.reduce((counts, product) => {
    const key = product.lineTypeAssessment.lineType;
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
  const turkcellFirsatPriceLadderCandidates = assessTurkcellFirsatPriceLadder(turkcellRawProducts);
  const turkcellParentGroups = [...turkcellRawProducts.reduce((groups, product) => {
    const parentId = String(product?.parent_id ?? '(missing)');
    if (!groups.has(parentId)) groups.set(parentId, []);
    groups.get(parentId).push(product);
    return groups;
  }, new Map()).entries()].map(([parentId, products]) => ({
    parentId,
    count: products.length,
    categories: [...new Set(products.map(p => String(p?.category_name ?? p?.category ?? '(empty)')))],
    availability: products.reduce((counts, p) => {
      const key = p?.available === true ? 'available' : p?.available === false ? 'unavailable' : 'unknown';
      counts[key] = (counts[key] || 0) + 1;
      return counts;
    }, {}),
    quantityModes: products.reduce((counts, p) => {
      const q = p?.qty_values ?? p?.qtyValues ?? null;
      const key = q === null ? 'unspecified' : JSON.stringify(q);
      counts[key] = (counts[key] || 0) + 1;
      return counts;
    }, {}),
    products: products.map(pick)
  })).sort((a,b) => Number(a.parentId) - Number(b.parentId));
  const turkcellFirsatProducts = turkcellProducts.filter(product =>
    /f[ıi]rsat/i.test([product.name, product.category_name, product.description].filter(Boolean).join(' '))
  );
  return {
    supplierProductCount: sourceRows.length,
    productCount: rows.length,
    excludedCarrierProductCount: excludedCarrierRows.length,
    excludedCarrierCategories,
    focusProducts,
    anomalyParentGroups,
    turkcellProductCount: turkcellProducts.length,
    turkcellLineTypeCounts,
    turkcellFirsatProductCount: turkcellFirsatProducts.length,
    turkcellFirsatPriceLadderCandidates,
    turkcellParentGroups,
    turkcellFirsatProducts,
    turkcellProducts,
    pricedProductCount: priced,
    missingCurrencyCount: missingCurrency,
    currencyFieldCounts: Object.fromEntries(currencyFields),
    priceFieldCounts: Object.fromEntries(priceFieldCounts),
    categoryCount: categories.size,
    categoryCounts: Object.fromEntries([...categories.entries()].sort((a,b)=>b[1]-a[1]).slice(0,60)),
    priceDistribution: prices.length ? {
      count: prices.length, min: prices[0], median: prices[Math.floor(prices.length/2)], max: prices[prices.length-1],
      over1e6: prices.filter(n => n > 1e6).length, over1e9: prices.filter(n => n > 1e9).length, over1e12: prices.filter(n => n > 1e12).length
    } : null,
    largestRawPrices: largestPrices,
    sameNameSameQuantityDifferentPriceGroupCount: priceVariantGroups.length,
    largestSameNameSameQuantityPriceDisagreements: priceVariantGroups.slice(0, 25).map(x => ({
      minPrice: x.min, maxPrice: x.max, ratio: x.ratio, products: x.group.map(pick)
    })),
    proxyVpnMatchCount: proxyMatches.length,
    proxyVpnMatches: proxyMatches,
    exactDuplicateCandidatesCount: exactDuplicateGroups.length,
    exactDuplicateCandidateRows: exactDuplicateGroups.reduce((sum,g)=>sum+g.length,0),
    exactDuplicateCandidates: duplicateCandidates,
    sameNameVariantGroupsCount: sameNameGroups.length,
    sameNameVariantGroups: sameNameVariants
  };
}
(async () => {
  const profile = await get('profile');
  if (profile !== null) {
    const obj = profile && typeof profile === 'object' ? (profile.data || profile.profile || profile) : {};
    const safe = {};
    if (obj && typeof obj === 'object') for (const key of Object.keys(obj)) if (/name|account|balance|currency/i.test(key)) safe[key] = obj[key];
    console.log(JSON.stringify({ endpoint: 'profile', status: 200, profileSummary: safe }));
  }
  const productsData = await get('products');
  if (productsData === null) return;
  const rows = unwrapProducts(productsData);
  if (!rows) {
    console.log(JSON.stringify({ endpoint: 'products', status: 200, error: 'unrecognized_product_response_shape', topLevelKeys: productsData && typeof productsData === 'object' && !Array.isArray(productsData) ? Object.keys(productsData) : [] }));
    process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify({ endpoint: 'products', status: 200, audit: auditCatalog(rows) }));
})().catch(error => { console.error('Read-only supplier audit failed:', error.message); process.exit(1); });
