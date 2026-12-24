'use strict';
const { parseSupplierJson } = require('../../supplier-json.cjs');
const { classifySupplierQuantity, classifySupplierDenomination, compareSupplierQuantityBasis } = require('../../catalog-discovery');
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
  const diagnosticHeaders = {};
  for (const name of ['content-type', 'server', 'via', 'cf-ray', 'cf-mitigated', 'x-request-id', 'x-correlation-id', 'retry-after', 'x-cache']) {
    const value = response.headers.get(name);
    if (value) diagnosticHeaders[name] = value;
  }
  let data;
  try { data = raw ? parseSupplierJson(raw) : null; } catch { data = { nonJson: raw.slice(0, 500) }; }
  const responseBodyPreview = response.ok ? undefined : raw.slice(0, 240).replace(/[\\r\\n\\t]+/g, ' ').replace(/(api-token|authorization|token)\\s*[:=]\\s*[^,\\s\"]+/gi, '$1=[REDACTED]');
  const fullSummary = summarize(path, data);
  if (path === 'products' && fullSummary && fullSummary.currencyPairCandidates) {
    const bandCounts = {};
    for (const candidate of fullSummary.currencyPairCandidates) bandCounts[candidate.band] = (bandCounts[candidate.band] || 0) + 1;
    const compactPairs = fullSummary.currencyPairCandidates.map(candidate => ({
      service: candidate.service, serviceFamily: candidate.serviceFamily,
      quantityBasis: candidate.quantityBasis, priceBasis: candidate.priceBasis,
      band: candidate.band, ratio: candidate.ratio, confidence: candidate.confidence,
      conflictingEvidence: candidate.conflictingEvidence,
      linearityVerified: candidate.linearityVerified,
      products: candidate.products.map(product => ({
        id: product.id, name: product.name, rawPrice: product.rawPrice, productType: product.productType
      }))
    }));
    console.log(JSON.stringify({
      endpoint: path, status: response.status, responseHeaders: diagnosticHeaders,
      topLevelKeys: data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data) : [],
      dataSummary: {
        productCount: fullSummary.productCount, availabilityCounts: fullSummary.availabilityCounts,
        productTypes: fullSummary.productTypes, quantityClassificationCounts: fullSummary.quantityClassificationCounts,
        exactServiceQuantityGroups: fullSummary.exactServiceQuantityGroups,
        currencyPairRawPairCount: fullSummary.currencyPairRawPairCount,
        currencyPairDuplicatePairCount: fullSummary.currencyPairDuplicatePairCount,
        currencyPairCandidateCount: fullSummary.currencyPairCandidateCount,
        currencyPairBandCounts: bandCounts, currencyPairCandidates: compactPairs,
        packageQuantityUnknownAudit: {
          total: fullSummary.packageQuantityUnknownAudit.total,
          denominationTypeCounts: fullSummary.packageQuantityUnknownAudit.denominationTypeCounts,
          unknownPackageDenominationTypeCounts: fullSummary.packageQuantityUnknownAudit.unknownPackageDenominationTypeCounts,
          categoryCount: fullSummary.packageQuantityUnknownAudit.categoryCount,
          topCategories: fullSummary.packageQuantityUnknownAudit.topCategories
        }
      }
    }));
  } else {
    console.log(JSON.stringify({ endpoint: path, status: response.status, responseHeaders: diagnosticHeaders, topLevelKeys: data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data) : [], responseBodyPreview, dataSummary: fullSummary }));
  }
  if (path === 'products' && response.ok) {
    const summary = summarize(path, data);
    const audit = summary.packageQuantityUnknownAudit;
    console.log(JSON.stringify({
      auditType: 'unknown-package-denomination-audit',
      totalUnknownPackageRows: audit.total,
      denominationTypeCounts: audit.denominationTypeCounts,
      unknownPackageDenominationTypeCounts: audit.unknownPackageDenominationTypeCounts,
      topCategories: audit.topCategories,
      categoryCount: audit.categoryCount,
      samplesPerCategory: audit.samplesPerCategory,
      denominationSamples: audit.denominationSamples.slice(0, 40),
      sampleUnknownPackageRows: audit.samples.slice(0, 12)
    }));
    for (const categoryAudit of audit.categorySamples) {
      console.log(JSON.stringify({
        auditType: 'unknown-package-category-samples',
        category: categoryAudit.category,
        totalRows: categoryAudit.totalRows,
        samples: categoryAudit.samples
      }));
    }
  }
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
  const classification = classifySupplierQuantity(row);
  const params = row && row.params;
  const paramLabels = Array.isArray(params) ? params.filter(x => typeof x === 'string').slice(0, 8) : [];
  return {
    classification: classification.classification,
    productDenomination: classifySupplierDenomination(row),
    min: classification.min,
    max: classification.max,
    quantity: classification.quantity,
    optionsCount: classification.options ? classification.options.length : 0,
    paramsShape: shape(params),
    qtyValuesShape: shape(row && row.qty_values),
    paramLabels
  };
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
  const currencyPairCandidates = [];
  const serviceGroups = new Map();
  function serviceStem(row, preserveLeadingNumber = false) {
    const rawName = String(row.name ?? '').normalize('NFKC').toLowerCase().trim();
    if (!rawName || rawName === 'null' || rawName === 'undefined') return '';
    const withoutLeadingNumber = preserveLeadingNumber ? rawName : rawName.replace(/^\s*[\d,.]+\s*/, '');
    return withoutLeadingNumber.replace(/\s+/g, ' ').replace(/[|–—-]+/g, ' ').trim();
  }
  function quantitySignature(row) {
    const classification = classifySupplierQuantity(row);
    const denomination = classifySupplierDenomination(row);
    const content = denomination ? JSON.stringify(denomination)
      : String(row.name ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
    if (classification.classification === 'fixed-package') return 'fixed-order-qty:' + String(classification.quantity) + ':content:' + content;
    if (classification.classification === 'fixed-named-amount') return 'fixed-content-denomination:' + String(classification.quantity);
    if (classification.classification === 'open-amount') return 'open-amount-range:' + String(classification.min) + ':' + String(classification.max);
    if (classification.classification === 'fixed-options') return 'unverified-options-product:' + String(row.id);
    return classification.classification + ':' + String(row.id);
  }
  function comparisonPrice(row) {
    const raw = Number(row.price);
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const classification = classifySupplierQuantity(row);
    if (classification.classification === 'fixed-named-amount') {
      return { value: raw, basis: 'fixed-package-total', namedQuantity: classification.quantity };
    }
    if (classification.classification === 'open-amount') {
      // For amount products, price is compared as the supplier's unit rate.
      // Never divide by a leading name number: it may be product denomination, not order quantity.
      return { value: raw, basis: 'unit-price-from-amount-schema', namedQuantity: null };
    }
    if (classification.classification === 'fixed-package') {
      return { value: raw, basis: 'fixed-package-total', namedQuantity: classification.quantity };
    }
    return null;
  }
  function withinRatio(ratio, min, max) { return ratio >= min && ratio <= max; }
  for (const row of rows) {
    const classification = classifySupplierQuantity(row);
    // For open-amount products, a leading number may be a content denomination,
    // so only compare products with the same full normalized name.
    // Preserve leading numeric content on fixed packages: it is often the bundle denomination,
    // not a service prefix. Compare only matching product content across supplier copies.
    const stem = serviceStem(row, ['open-amount', 'fixed-package'].includes(classification.classification));
    const price = comparisonPrice(row);
    if (!stem || !price || !Number.isFinite(price.value) || price.value <= 0 || !row.name || String(row.name).trim().toLowerCase() === 'null') continue;
    const quantity = quantitySignature(row);
    const groupingQuantity = classification.classification === 'open-amount' ? 'open-amount-comparison' : quantity;
    const key = JSON.stringify([stem, groupingQuantity, price.basis]);
    if (!serviceGroups.has(key)) serviceGroups.set(key, []);
    serviceGroups.get(key).push({
      row, price: price.value, priceBasis: price.basis, namedQuantity: price.namedQuantity,
      stem, serviceFamily: serviceStem(row, false), quantity
    });
  }
  const fxBands = [
    { label: 'USD↔TRY', min: 51.5, max: 53, interpretation: 'one price may be USD and the other TRY' },
    { label: 'TRY↔SYP-new', min: 2.5, max: 3.35, interpretation: 'one price may be TRY and the other new SYP' },
    { label: 'TRY↔SYP-old', min: 250, max: 335, interpretation: 'one price may be TRY and the other old SYP' }
  ];
  for (const group of serviceGroups.values()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
      const a = group[i], b = group[j];
      if (a.row.id === b.row.id) continue;
      const quantityComparison = compareSupplierQuantityBasis(a.row, b.row);
      if (!quantityComparison.comparable) continue;
      const ratio = Math.max(a.price,b.price) / Math.min(a.price,b.price);
      const band = fxBands.find(x => withinRatio(ratio,x.min,x.max));
      if (!band) continue;
      const quantityBasis = quantityComparison.basis === 'overlapping-open-amount-range'
        ? 'open-overlap:' + quantityComparison.min + ':' + quantityComparison.max
        : a.quantity;
      currencyPairCandidates.push({
        service: a.stem, serviceFamily: a.serviceFamily, quantityBasis, priceBasis: a.priceBasis, band: band.label, ratio: Number(ratio.toFixed(6)),
        overlapRange: quantityComparison.basis === 'overlapping-open-amount-range' ? { min: quantityComparison.min, max: quantityComparison.max } : undefined,
        linearityVerified: quantityComparison.linearityVerified,
        interpretation: band.interpretation,
        products: [
          { id:a.row.id, name:a.row.name, rawPrice:a.row.price, comparisonPrice:a.price, namedQuantity:a.namedQuantity, productType:a.row.product_type, orderQuantitySchema:a.row.qty_values ?? null, productDenomination:classifySupplierDenomination(a.row), available:a.row.available },
          { id:b.row.id, name:b.row.name, rawPrice:b.row.price, comparisonPrice:b.price, namedQuantity:b.namedQuantity, productType:b.row.product_type, orderQuantitySchema:b.row.qty_values ?? null, productDenomination:classifySupplierDenomination(b.row), available:b.row.available }
        ],
        confidence: quantityComparison.basis === 'overlapping-open-amount-range'
          ? 'very low: assumed unit price; range overlap only; price linearity is unverified'
          : 'low: inferred only from numeric ratio; supplier currency is undocumented'
      });
    }
  }
  // Elevate only repeated, same-ratio fixed-package evidence; flag any product ID
  // that appears in more than one exchange-rate band as conflicting evidence.
  const bandsByProductId = new Map();
  for (const candidate of currencyPairCandidates) {
    for (const product of candidate.products) {
      const id = String(product.id);
      if (!bandsByProductId.has(id)) bandsByProductId.set(id, new Set());
      bandsByProductId.get(id).add(candidate.band);
    }
  }
  const repeatedFixedGroups = new Map();
  for (const candidate of currencyPairCandidates) {
    if (candidate.priceBasis !== 'fixed-package-total') continue;
    const key = JSON.stringify([candidate.serviceFamily, candidate.band]);
    if (!repeatedFixedGroups.has(key)) repeatedFixedGroups.set(key, []);
    repeatedFixedGroups.get(key).push(candidate);
  }
  for (const candidate of currencyPairCandidates) {
    candidate.conflictingEvidence = candidate.products.some(product =>
      (bandsByProductId.get(String(product.id))?.size || 0) > 1
    );
    if (candidate.conflictingEvidence) {
      candidate.confidence = 'very low: the same supplier product ID appears in multiple exchange-rate bands; currency evidence conflicts';
      continue;
    }
    if (candidate.priceBasis === 'fixed-package-total') {
      const group = repeatedFixedGroups.get(JSON.stringify([candidate.serviceFamily, candidate.band])) || [];
      const distinctDenominations = new Set(group.map(item => item.quantityBasis));
      const ratios = group.map(item => item.ratio);
      const stableRatio = ratios.length >= 3 && Math.max(...ratios) - Math.min(...ratios) <= 0.00001;
      if (distinctDenominations.size >= 3 && stableRatio) {
        candidate.confidence = 'medium: same ratio repeats across ' + distinctDenominations.size +
          ' fixed product denominations for this service; supplier currency remains undocumented';
      }
    }
  }
  currencyPairCandidates.sort((a,b) => (a.band.localeCompare(b.band)) || (b.ratio-a.ratio));
  const uniqueCandidatePatterns = new Map();
  for (const candidate of currencyPairCandidates) {
    const prices = candidate.products.map(product => String(product.rawPrice)).sort();
    const key = JSON.stringify([candidate.service, candidate.quantityBasis, candidate.priceBasis, candidate.band, candidate.ratio, prices]);
    const existing = uniqueCandidatePatterns.get(key);
    if (!existing) {
      uniqueCandidatePatterns.set(key, { ...candidate, duplicateProductIds: [] });
    } else {
      for (const product of candidate.products) {
        if (!existing.products.some(item => String(item.id) === String(product.id)) &&
            !existing.duplicateProductIds.includes(product.id)) existing.duplicateProductIds.push(product.id);
      }
    }
  }
  const unknownPackageRows = rows.filter(row => classifySupplierQuantity(row).classification === 'package-quantity-unknown');
  const denominationCounts = new Map();
  const unknownPackageCategories = new Map();
  const denominationSamples = [];
  for (const row of rows) {
    const denomination = classifySupplierDenomination(row);
    if (denomination) {
      denominationCounts.set(denomination.type, (denominationCounts.get(denomination.type) || 0) + 1);
      if (denominationSamples.length < 100) denominationSamples.push({
        id: row.id, name: row.name, category: row.category_name, denomination,
        supplierPriceRaw: row.price
      });
    }
  }
  for (const row of unknownPackageRows) {
    const category = String(row.category_name ?? '(blank)');
    unknownPackageCategories.set(category, (unknownPackageCategories.get(category) || 0) + 1);
  }
  const unknownPackageDenominationCounts = new Map();
  for (const row of unknownPackageRows) {
    const denomination = classifySupplierDenomination(row);
    if (denomination) {
      unknownPackageDenominationCounts.set(denomination.type, (unknownPackageDenominationCounts.get(denomination.type) || 0) + 1);
    }
  }
  // Stratified audit: sample across every category instead of taking only the first rows.
  const unknownPackageRowsByCategory = new Map();
  for (const row of unknownPackageRows) {
    const category = String(row.category_name ?? '(blank)');
    if (!unknownPackageRowsByCategory.has(category)) unknownPackageRowsByCategory.set(category, []);
    unknownPackageRowsByCategory.get(category).push(row);
  }
  const unknownPackageSamplesByCategory = [...unknownPackageRowsByCategory.entries()]
    .sort((a,b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([category, categoryRows]) => ({
      category,
      totalRows: categoryRows.length,
      samples: categoryRows.slice(0, 4).map(row => ({
        id: row.id, name: row.name, price: row.price, base_price: row.base_price,
        product_type: row.product_type, parent_id: row.parent_id,
        qty_values: row.qty_values, params: row.params,
        quantityInspection: inspectQuantity(row)
      }))
    }));
  const unknownPackageSamples = unknownPackageRows.slice(0, 35).map(row => ({
    id: row.id, name: row.name, category: row.category_name, price: row.price,
    product_type: row.product_type, qty_values: row.qty_values, params: row.params,
    quantityInspection: inspectQuantity(row)
  }));
  const deduplicatedCandidates = [...uniqueCandidatePatterns.values()];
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
    exactServiceQuantityGroups: [...serviceGroups.values()].filter(g => g.length > 1).length,
    currencyPairRawPairCount: currencyPairCandidates.length,
    currencyPairDuplicatePairCount: currencyPairCandidates.length - deduplicatedCandidates.length,
    currencyPairCandidateCount: deduplicatedCandidates.length,
    currencyPairCandidates: deduplicatedCandidates.slice(0,200),
    packageQuantityUnknownAudit: {
      total: unknownPackageRows.length,
      denominationTypeCounts: [...denominationCounts.entries()].sort((a,b) => b[1]-a[1]),
      unknownPackageDenominationTypeCounts: [...unknownPackageDenominationCounts.entries()].sort((a,b) => b[1]-a[1]),
      topCategories: [...unknownPackageCategories.entries()].sort((a,b) => b[1]-a[1]).slice(0,25),
      categoryCount: unknownPackageRowsByCategory.size,
      samplesPerCategory: 4,
      categorySamples: unknownPackageSamplesByCategory,
      denominationSamples,
      samples: unknownPackageSamples
    },
    samplesByProductType: samplesByType,
    samplesByQuantityClassification: samplesByClass,
    note: 'Candidate classifications only; inspect raw params and qty_values before treating any product as definitively open or fixed. No supplier write, purchase, or shipping request is made.'
  };
}
(async () => {
  await get('profile');
  await get('products');
})().catch(error => { console.error('Read-only supplier check failed:', error.message); process.exit(1); });
