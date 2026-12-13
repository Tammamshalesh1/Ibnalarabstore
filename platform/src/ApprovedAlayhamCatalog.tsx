import { useMemo, useState } from "react";
import { calculateCatalogPrice, isValidCatalogSupplierPrice } from "../../shared/pricing-core.mjs";

type CatalogProduct = {
  id: string;
  name: string;
  nameAr?: string;
  category: string;
  supplierPrice: number;
  basePrice?: number;
  customerPrice?: number;
  currency: string;
  imageUrl?: string;
  available: boolean;
  profitPercent?: number;
  productType?: string;
  parentId?: string;
  params?: unknown;
  qtyValues?: unknown;
  raw?: Record<string, unknown>;
};

type ApprovedProduct = CatalogProduct & {
  profitPercent: number;
  customerPrice: number;
};

const money = (value: number, currency: string) =>
  new Intl.NumberFormat("ar", { maximumFractionDigits: 6 }).format(value) + " " + currency;

function normalizeSearchValue(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[٠-٩]/g, digit => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .toLocaleLowerCase("ar")
    .trim();
}

function parseProducts(payload: any, _supplierCurrency = "TRY"): CatalogProduct[] {
  const rows = Array.isArray(payload) ? payload
    : Array.isArray(payload?.products) ? payload.products
    : Array.isArray(payload?.data) ? payload.data
    : Array.isArray(payload?.items) ? payload.items : [];
  const seen = new Set<string>();
  return rows.map((item: any, index: number) => {
    const id = String(item?.id ?? item?.providerProductId ?? item?.provider_product_id ?? "").trim();
    // AlayhamCell's documented product response uses price as the charged supplier
    // price and base_price as a separate reference/base value. Never substitute one
    // for the other.
    const priceValue = item?.price ?? item?.supplierPrice ?? item?.supplier_price;
    // The AlayhamCell supplier account and its saved catalog are denominated in TRY.
    // Keep this account-level currency authoritative even when older product rows omit it.
    const currency = "TRY";
    const supplierPrice = Number(priceValue);
    const name = String(item?.name ?? item?.title ?? item?.product_name ?? "").trim();
    const key = id || "missing-" + index;
    if (seen.has(key)) throw new Error("ملف الكتالوج يحتوي على معرّفات منتجات مكررة: " + key);
    seen.add(key);
    return {
      id,
      name,
      nameAr: String(item?.nameAr ?? item?.name_ar ?? "").trim(),
      category: String(item?.category_name ?? item?.categor_name ?? item?.category ?? item?.categoryName ?? "غير مصنف"),
      supplierPrice,
      basePrice: item?.base_price == null && item?.basePrice == null ? undefined : Number(item?.base_price ?? item?.basePrice),
      customerPrice: item?.customerPrice == null ? undefined : Number(item.customerPrice),
      currency,
      imageUrl: String(item?.imageUrl ?? item?.image_url ?? item?.image ?? item?.photo_url ?? ""),
      available: !(item?.available === false || item?.available === 0 || item?.available === "0" || item?.available === "false" || item?.status === "unavailable"),
      profitPercent: item?.profitPercent == null ? undefined : Number(item.profitPercent),
      productType: String(item?.product_type ?? item?.productType ?? ""),
      parentId: String(item?.parent_id ?? item?.parentId ?? ""),
      params: item?.params ?? null,
      qtyValues: item?.qty_values ?? item?.qtyValues ?? null,
      raw: item && typeof item === "object" ? item : {}
    };
  });
}

export default function ApprovedAlayhamCatalog({ user }: { user: { uid: string; getIdToken: (forceRefresh?: boolean) => Promise<string> } | null }) {
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mode, setMode] = useState<"global" | "per_product">("global");
  const [globalPercent, setGlobalPercent] = useState("20");
  const [productPercents, setProductPercents] = useState<Record<string, string>>({});
  const [customerPriceOverrides, setCustomerPriceOverrides] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [existingCount, setExistingCount] = useState(0);
  const [discoverySummary, setDiscoverySummary] = useState("");
  const [discoveredPriceChanges, setDiscoveredPriceChanges] = useState<Array<{ id: string; name: string; oldSupplierPrice: number; newSupplierPrice: number; currency: string }>>([]);
  const [showingDiscoveredProducts, setShowingDiscoveredProducts] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 50;

  const categories = useMemo(() => Array.from(new Set(products.map(p => p.category).filter(Boolean))).sort((a, b) => a.localeCompare(b, "ar")), [products]);
  const visibleProducts = useMemo(() => products.filter(product => {
    const term = normalizeSearchValue(search);
    const searchableValues = [
      product.id, product.name, product.nameAr, product.category, product.productType,
      product.raw?.providerProductId, product.raw?.provider_product_id,
      product.raw?.product_id, product.raw?.product_code, product.raw?.sku
    ];
    return (category === "all" || product.category === category) &&
      (!term || searchableValues.some(value => normalizeSearchValue(value).includes(term)));
  }), [products, search, category]);

  const totalPages = Math.max(1, Math.ceil(visibleProducts.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedProducts = useMemo(() => visibleProducts.slice((safePage - 1) * pageSize, safePage * pageSize), [visibleProducts, safePage]);

  const duplicateNameInfo = useMemo(() => {
    const groups = new Map<string, CatalogProduct[]>();
    for (const product of products) {
      const key = normalizeSearchValue(product.name);
      if (!key) continue;
      const group = groups.get(key) || [];
      group.push(product);
      groups.set(key, group);
    }
    const info = new Map<string, { count: number; pricesDiffer: boolean }>();
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const priceKeys = new Set(group.map(product =>
        [product.supplierPrice, product.customerPrice ?? ""].join("|")
      ));
      for (const product of group) {
        info.set(product.id, { count: group.length, pricesDiffer: priceKeys.size > 1 });
      }
    }
    return info;
  }, [products]);

  async function loadApprovedFile() {
    setLoading(true); setError(""); setNotice("");
    try {
      // Read the approved catalog through the authenticated admin-only Render route.
      // Never expose supplier IDs, costs, or private parameters in the public Hosting bundle.
      const result = await catalogFileRequest("approved", "GET");
      const payload = result.data;
      const parsed = parseProducts(payload);
      const pricing = payload?.pricing || {};
      setProducts(parsed);
      setCurrentPage(1);
      setShowingDiscoveredProducts(false);
      setExistingCount(parsed.length);
      setMode(pricing.mode === "per_product" ? "per_product" : "global");
      setGlobalPercent(pricing.globalProfitPercent == null ? "" : String(pricing.globalProfitPercent));
      setProductPercents(Object.fromEntries(parsed.map((p: any) => [p.id, p.profitPercent == null ? "" : String(p.profitPercent)])));
      setCustomerPriceOverrides(Object.fromEntries(parsed.filter(p => Number.isFinite(p.customerPrice) && Number(p.customerPrice) > 0).map(p => [p.id, String(p.customerPrice)])));
      setSelectedIds(parsed.map(p => p.id).filter(Boolean));
      setNotice("تم تحميل " + parsed.length + " منتجاً من الملف الخاص المعتمد عبر تحقق المدير. لم تتم قراءة أو كتابة أي بيانات في Firestore.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تحميل الملف.");
    } finally { setLoading(false); }
  }

  function preserveSelectionAndPricing(nextProducts: CatalogProduct[]) {
    const previousById = new Map(products.map(product => [product.id, product]));
    const previouslySelected = new Set(selectedIds);
    const nextIds = new Set(nextProducts.map(product => product.id));
    setSelectedIds(nextProducts
      .filter(product => product.id && product.available && previouslySelected.has(product.id))
      .map(product => product.id));
    setProductPercents(Object.fromEntries(nextProducts.map(product => {
      const previous = previousById.get(product.id);
      const value = productPercents[product.id] ?? previous?.profitPercent ?? product.profitPercent;
      return [product.id, value == null ? "" : String(value)];
    })));
    setCustomerPriceOverrides(Object.fromEntries(nextProducts.flatMap(product => {
      const previous = previousById.get(product.id);
      const value = customerPriceOverrides[product.id] ?? previous?.customerPrice ?? product.customerPrice;
      return value != null && Number.isFinite(Number(value)) && Number(value) > 0
        ? [[product.id, String(value)]]
        : [];
    })));
    return nextIds;
  }

  async function fetchSupplierCatalog() {
    if (!user) { setError("سجّل الدخول بحساب المدير أولاً."); return; }
    setLoading(true); setError(""); setNotice("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell/products", {
        method: "GET",
        headers: { Authorization: "Bearer " + idToken, Accept: "application/json" },
        cache: "no-store"
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true || !Array.isArray(result?.data)) throw new Error(result?.error || "تعذر جلب كتالوج المورد.");
      const supplierCurrency = String(result?.supplierCurrency || "TRY").trim().toUpperCase() || "TRY";
      const parsed = parseProducts(result.data, supplierCurrency);
      if (!parsed.length) throw new Error("اتصل الخادم بالمورد، لكن لم تصل أي منتجات.");
      preserveSelectionAndPricing(parsed);
      setProducts(parsed);
      setShowingDiscoveredProducts(false);
      const currencySource = result?.currencySource === "api_profile" ? "استجابة الملف الشخصي من API"
        : result?.currencySource === "api_products" ? "استجابة المنتجات من API"
        : result?.currencySource === "account_setting" ? "إعداد عملة الحساب على Render (مبني على الرمز الظاهر بحساب المورد)" : "غير متاح";
      setNotice("تم جلب " + parsed.length + " منتجاً مباشرة من المورد. العملة: " + (supplierCurrency || "غير محددة") + " — المصدر: " + currencySource + ". سعر المورد مأخوذ من price، والسعر الأساسي محفوظ منفصلاً من base_price. لم يتم حفظ شيء في Firebase.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر الاتصال بمورّد AlayhamCell.");
    } finally { setLoading(false); }
  }

  async function discoverNewSupplierProducts() {
    if (!user) { setError("سجّل الدخول بحساب المدير أولاً."); return; }
    setLoading(true); setError(""); setNotice(""); setDiscoverySummary(""); setDiscoveredPriceChanges([]);
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell/discover", {
        method: "GET",
        headers: { Authorization: "Bearer " + idToken, Accept: "application/json" },
        cache: "no-store"
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true || !Array.isArray(result?.data)) {
        throw new Error(result?.error || "تعذر فحص المنتجات الجديدة.");
      }
      const parsed = parseProducts(result.data, "TRY");
      const priceChanges = Array.isArray(result.priceChanges) ? result.priceChanges : [];
      setDiscoveredPriceChanges(priceChanges);
      const available = parsed.filter(product => product.id && product.available && isValidCatalogSupplierPrice(product.supplierPrice));
      setExistingCount(Number(result.approvedCount || 0));
      setDiscoverySummary("تمت مقارنة " + Number(result.supplierCount || 0).toLocaleString("ar") +
        " منتجاً لدى المورد مع " + Number(result.approvedCount || 0).toLocaleString("ar") +
        " منتجاً معتمداً في متجرك.");
      if (!parsed.length) {
        setNotice(priceChanges.length
          ? "لا توجد منتجات جديدة. تم العثور على " + priceChanges.length + " تغيير سعر لخدمات موجودة؛ راجعها بشكل منفصل. لم يتم حفظ أو نشر أي تغيير."
          : "اكتمل الفحص: لا توجد منتجات جديدة أو تغييرات أسعار قابلة للرصد. لم يتم حفظ أو نشر أي تغيير.");
        return;
      }
      setProducts(parsed);
      setCurrentPage(1);
      setShowingDiscoveredProducts(true);
      setSelectedIds(available.map(product => product.id));
      setProductPercents(Object.fromEntries(parsed.map(product => [product.id, mode === "global" ? globalPercent : ""])));
      setCustomerPriceOverrides({});
      setSearch("");
      setCategory("all");
      setCurrentPage(1);
      setNotice("اكتشفنا " + parsed.length.toLocaleString("ar") + " منتجاً جديداً، منها " +
        available.length.toLocaleString("ar") + " متاحاً. تم تحديد المنتجات المتاحة فقط؛ راجعها واضبط هامش الربح ثم اضغط «حفظ التعديلات ونشرها فوراً» لإضافتها. لم تتم إضافة أو نشر أي منتج تلقائياً، ولم تتم قراءة أو كتابة Firestore.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر فحص المنتجات الجديدة.");
    } finally { setLoading(false); }
  }

  async function refreshApprovedPricesFromSupplier() {
    if (!user) { setError("سجّل الدخول بحساب المدير أولاً."); return; }
    setLoading(true); setError(""); setNotice("");
    try {
      // Explicit admin action: supplier API + private GitHub catalog only.
      // This path never reads or writes Firestore.
      const [approvedResult, idToken] = await Promise.all([
        catalogFileRequest("approved", "GET"),
        user.getIdToken()
      ]);
      const currentPayload = approvedResult.data || {};
      const approvedRows = Array.isArray(currentPayload.products) ? currentPayload.products : [];
      if (!approvedRows.length) throw new Error("لا توجد خدمات معتمدة لتحديث أسعارها.");
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell/products", {
        method: "GET",
        headers: { Authorization: "Bearer " + idToken, Accept: "application/json" },
        cache: "no-store"
      });
      const liveResult = await response.json();
      if (!response.ok || liveResult?.ok !== true || !Array.isArray(liveResult?.data) || !liveResult.data.length) {
        throw new Error(liveResult?.error || "تعذر جلب أسعار المورد الحالية.");
      }
      const liveProducts = parseProducts(liveResult.data, "TRY");
      const liveById = new Map(liveProducts.map(product => [product.id, product]));
      let updated = 0, unchanged = 0, missing = 0, unavailable = 0, invalid = 0;
      const nextRows = approvedRows.map((saved: any) => {
        const live = liveById.get(String(saved.providerProductId || saved.id));
        if (!live) { missing++; return saved; }
        if (!live.available) { unavailable++; return saved; }
        if (!isValidCatalogSupplierPrice(live.supplierPrice)) { invalid++; return saved; }
        const percent = Number(saved.profitPercent ??
          (currentPayload.pricing?.mode === "global" ? currentPayload.pricing?.globalProfitPercent : NaN));
        if (!Number.isFinite(percent) || percent < 0 || percent > 500) { invalid++; return saved; }
        const nextSupplierPrice = Number(live.supplierPrice.toFixed(6));
        const nextCustomerPrice = calculateCatalogPrice(nextSupplierPrice, percent);
        if (!Number.isFinite(nextCustomerPrice) || nextCustomerPrice < nextSupplierPrice || nextCustomerPrice <= 0) {
          invalid++; return saved;
        }
        if (Number(saved.supplierPrice) !== nextSupplierPrice || Number(saved.customerPrice) !== nextCustomerPrice) updated++;
        else unchanged++;
        return {
          ...saved,
          supplierPrice: nextSupplierPrice,
          ...(live.basePrice != null && Number.isFinite(live.basePrice) ? { basePrice: live.basePrice } : {}),
          customerPrice: nextCustomerPrice,
          profitPercent: percent,
          currency: "TRY"
        };
      });
      if (updated === 0) {
        setNotice("اكتمل فحص " + approvedRows.length + " خدمة؛ لا توجد أسعار متغيرة قابلة للتحديث. لم يتم حفظ أو نشر أي تغيير. غير الموجودة: " + missing + "، غير المتاحة: " + unavailable + "، غير الصالحة: " + invalid + ".");
        return;
      }
      const nextPayload = { ...currentPayload, schemaVersion: 1, provider: "alayhamcell", updatedAt: new Date().toISOString(), products: nextRows };
      await catalogFileRequest("approved", "PUT", nextPayload);
      const publishResponse = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell/publish", {
        method: "POST",
        headers: { Authorization: "Bearer " + idToken, Accept: "application/json" },
        cache: "no-store"
      });
      const published = await publishResponse.json();
      if (!publishResponse.ok || published?.ok !== true || published?.published !== true) {
        throw new Error(published?.error || "تم حفظ الأسعار الجديدة لكن تعذر تأكيد نشرها للعملاء.");
      }
      const refreshed = parseProducts({ products: nextRows }, "TRY");
      setProducts(refreshed);
      setSelectedIds(refreshed.map(product => product.id));
      setProductPercents(Object.fromEntries(refreshed.map(product => [product.id, String(product.profitPercent ?? "")])));
      setCustomerPriceOverrides({});
      setExistingCount(refreshed.length);
      setNotice("تم تحديث " + updated + " تكلفة مورد وإعادة حساب سعر البيع وفق نسبة الربح المحفوظة لكل خدمة، ثم نشرها للعملاء. لم تُضف أو تُحذف خدمات، ولم تتم قراءة أو كتابة Firestore. خدمات لم تظهر لدى المورد: " + missing + "، غير متاحة: " + unavailable + "، غير صالحة: " + invalid + ".");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تحديث أسعار المورد.");
    } finally { setLoading(false); }
  }

  async function importSupplierFile(file?: File) {
    if (!file) return;
    setError(""); setNotice("");
    try {
      const payload = JSON.parse(await file.text());
      const parsed = parseProducts(payload, "TRY");
      if (!parsed.length) throw new Error("لم أجد قائمة منتجات مفهومة داخل الملف.");
      preserveSelectionAndPricing(parsed);
      setProducts(parsed);
      setNotice("تم تحميل " + parsed.length + " منتجاً من الملف المحلي. لم يتم الاتصال بالمورد أو حفظ أي شيء في Firebase.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "ملف JSON غير صالح.");
    }
  }


  async function publishApprovedCatalog() {
    if (!user) { setError("سجّل الدخول بحساب المدير أولاً."); return; }
    setLoading(true); setError(""); setNotice("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell/publish", {
        method: "POST",
        headers: { Authorization: "Bearer " + idToken, Accept: "application/json" },
        cache: "no-store"
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true || result?.published !== true) {
        throw new Error(result?.error || "تعذر نشر كتالوج العملاء.");
      }
      setNotice("تم تحديث كتالوج العملاء بنجاح: " + Number(result.count).toLocaleString("ar") + " منتجاً. المنتجات غير الجاهزة للشراء ستظهر بحالة غير متاحة. لم تتم قراءة أو كتابة أي بيانات في Firestore.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر نشر كتالوج العملاء.");
    } finally { setLoading(false); }
  }

  async function removeApprovedProduct(product: CatalogProduct) {
    if (!user) { setError("سجّل الدخول بحساب المدير أولاً."); return; }
    const confirmed = window.confirm(
      "هل تريد إزالة «" + product.name + "» من كتالوج العملاء؟\n\nستختفي من قائمة الخدمات الجديدة بعد النشر. لن تُحذف الطلبات السابقة أو حسابات العملاء أو أرصدتهم، ولن يتم تعديل Firestore."
    );
    if (!confirmed) return;
    setLoading(true); setError(""); setNotice("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch(
        "https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell/approved/" + encodeURIComponent(product.id),
        {
          method: "DELETE",
          headers: { Authorization: "Bearer " + idToken, Accept: "application/json" },
          cache: "no-store"
        }
      );
      const result = await response.json();
      if (!response.ok || result?.ok !== true || result?.removed !== true || result?.published !== true) {
        throw new Error(result?.error || "تعذر إزالة الخدمة من كتالوج العملاء.");
      }
      const nextProducts = products.filter(item => item.id !== product.id);
      setProducts(nextProducts);
      setSelectedIds(current => current.filter(id => id !== product.id));
      setProductPercents(current => { const next = { ...current }; delete next[product.id]; return next; });
      setCustomerPriceOverrides(current => { const next = { ...current }; delete next[product.id]; return next; });
      setExistingCount(Number(result.count));
      setNotice("تمت إزالة «" + product.name + "» من ملف الاعتماد ونشر القائمة الجديدة للعملاء. المتبقي: " +
        Number(result.count).toLocaleString("ar") + " خدمة. الطلبات السابقة وحسابات العملاء والأرصدة لم تتغير، ولم تتم قراءة أو كتابة Firestore.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر إزالة الخدمة.");
    } finally { setLoading(false); }
  }

  async function catalogFileRequest(kind: "draft" | "approved", method: "GET" | "PUT", payload?: unknown) {
    if (!user) throw new Error("سجّل الدخول بحساب المدير أولاً.");
    const idToken = await user.getIdToken();
    const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell/" + kind, {
      method,
      headers: { Authorization: "Bearer " + idToken, Accept: "application/json", ...(method === "PUT" ? { "Content-Type": "application/json" } : {}) },
      ...(method === "PUT" ? { body: JSON.stringify(payload) } : {}),
      cache: "no-store"
    });
    const result = await response.json();
    if (!response.ok || result?.ok !== true) throw new Error(result?.error || "تعذر التعامل مع ملف القائمة.");
    return result;
  }

  async function saveDraftSelection() {
    const chosen = products.filter(product => selectedIds.includes(product.id));
    if (!chosen.length) { setError("حدد منتجاً واحداً على الأقل لحفظه للمراجعة."); return; }
    setLoading(true); setError(""); setNotice("");
    try {
      const payload = {
        schemaVersion: 1, provider: "alayhamcell", updatedAt: new Date().toISOString(),
        products: chosen.map(product => ({
          id: product.id, providerProductId: product.id,
          name: product.name, nameAr: product.nameAr || "", category: product.category,
          imageUrl: product.imageUrl || "", supplierPrice: product.supplierPrice, basePrice: product.basePrice ?? null,
          currency: product.currency || "", available: product.available,
          productType: product.productType || "", parentId: product.parentId || "",
          params: product.params ?? null, qtyValues: product.qtyValues ?? null
        }))
      };
      const result = await catalogFileRequest("draft", "PUT", payload);
      setNotice("تم استبدال ملف قائمة المراجعة وحفظ " + result.count + " منتجاً في GitHub. لم يتم إنشاء خدمات أو تعديل Firebase.");
    } catch (err) { setError(err instanceof Error ? err.message : "تعذر حفظ قائمة المراجعة."); }
    finally { setLoading(false); }
  }

  async function saveApprovedSelection() {
    const chosen = products.filter(product => selectedIds.includes(product.id));
    if (!chosen.length) { setError("حدد منتجاً واحداً على الأقل."); return; }
    const invalid: string[] = [];
    const updates = chosen.map(product => {
      const rawPercent = mode === "global" ? globalPercent : (productPercents[product.id] ?? "");
      const percent = Number(rawPercent);
      const overrideRaw = customerPriceOverrides[product.id];
      const canCalculate = Number.isFinite(percent) && percent >= 0 && percent <= 500 &&
        isValidCatalogSupplierPrice(product.supplierPrice);
      const computedCustomerPrice = overrideRaw == null || overrideRaw.trim() === ""
        ? (canCalculate ? calculateCatalogPrice(product.supplierPrice, percent) : NaN) : Number(overrideRaw);
      if (!product.id || !product.name || !product.available ||
          !isValidCatalogSupplierPrice(product.supplierPrice) || !product.currency ||
          !Number.isFinite(percent) || rawPercent.trim() === "" || percent < 0 || percent > 500 ||
          !Number.isFinite(computedCustomerPrice) || computedCustomerPrice <= 0 ||
          computedCustomerPrice + 0.000001 < product.supplierPrice) {
        invalid.push(product.name || product.id || "منتج بدون معرّف"); return null;
      }
      return {
        product,
        customerPrice: Number(computedCustomerPrice.toFixed(6)),
        profitPercent: percent
      };
    }).filter(Boolean) as Array<{ product: CatalogProduct; customerPrice: number; profitPercent: number }>;
    if (invalid.length) {
      setError("لم يتم الحفظ. تحقق من توفر المنتجات وسعر المورد ونسبة الربح، وأن سعر العميل لا يقل عن تكلفة المورد: " + invalid.slice(0, 8).join("، ") + (invalid.length > 8 ? " وغيرها." : "."));
      return;
    }

    setLoading(true); setError(""); setNotice("");
    let saved = false;
    try {
      // Merge into the existing approved file. Editing one product must never
      // replace or remove other products that are already published.
      const current = await catalogFileRequest("approved", "GET");
      const currentPayload = current.data || {};
      const mergedProducts: any[] = Array.isArray(currentPayload.products) ? [...currentPayload.products] : [];
      const indexById = new Map<string, number>(mergedProducts.map((item, index) => [String(item.id), index]));

      for (const update of updates) {
        const { product, customerPrice, profitPercent } = update;
        const existingIndex = indexById.get(product.id);
        if (existingIndex !== undefined) {
          // Keep the supplier cost in sync with the live row selected by the admin.
          mergedProducts[existingIndex] = {
            ...mergedProducts[existingIndex],
            supplierPrice: product.supplierPrice,
            ...(product.basePrice != null ? { basePrice: product.basePrice } : {}),
            customerPrice,
            profitPercent
          };
        } else {
          // New products are added only when explicitly selected by the admin.
          mergedProducts.push({
            id: product.id, providerProductId: product.id, name: product.name, nameAr: product.nameAr,
            category: product.category, imageUrl: product.imageUrl || "",
            supplierPrice: product.supplierPrice, basePrice: product.basePrice ?? null,
            currency: product.currency, customerPrice, profitPercent, available: product.available,
            productType: product.productType || "", parentId: product.parentId || "",
            params: product.params ?? null, qtyValues: product.qtyValues ?? null
          });
          indexById.set(product.id, mergedProducts.length - 1);
        }
      }

      const payload = {
        schemaVersion: 1, provider: "alayhamcell", updatedAt: new Date().toISOString(),
        pricing: { mode, ...(mode === "global" ? { globalProfitPercent: Number(globalPercent) } : {}) },
        products: mergedProducts
      };
      const result = await catalogFileRequest("approved", "PUT", payload);
      saved = true;
      setExistingCount(result.count);

      // Publish the just-saved approved file immediately. This endpoint refreshes
      // the Render in-memory customer catalog and does not access Firestore.
      const idToken = await user!.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell/publish", {
        method: "POST",
        headers: { Authorization: "Bearer " + idToken, Accept: "application/json" },
        cache: "no-store"
      });
      const published = await response.json();
      if (!response.ok || published?.ok !== true || published?.published !== true) {
        throw new Error(published?.error || "تم حفظ الأسعار لكن تعذر تحديث نسخة العملاء فوراً.");
      }
      setShowingDiscoveredProducts(false);
      setNotice("تم حفظ تعديلات " + updates.length + " خدمة ونشرها فوراً للعملاء. بقيت بقية الخدمات كما هي. لم تتم قراءة أو كتابة أي بيانات في Firestore.");
    } catch (err) {
      const message = err instanceof Error ? err.message : "حدث خطأ غير متوقع.";
      setError(saved
        ? "تم حفظ التعديلات في الملف المعتمد، لكن تعذر تأكيد تحديث نسخة العملاء فوراً: " + message + " استخدم زر «نشر / تحديث الكتالوج للعملاء» بعد التحقق."
        : "تعذر حفظ تعديلات الأسعار: " + message);
    } finally { setLoading(false); }
  }

  async function loadSavedCatalog(kind: "draft" | "approved") {
    setLoading(true); setError(""); setNotice("");
    try {
      const result = await catalogFileRequest(kind, "GET");
      const supplierCurrency = kind === "draft" ? (String(result?.supplierCurrency || "TRY").trim().toUpperCase() || "TRY") : "TRY";
      const currencySource = kind === "draft" ? String(result?.currencySource || "unavailable") : "";
      const parsed = parseProducts(result.data, supplierCurrency);
      if (kind === "approved" && parsed.length === 0) {
        setError("لا توجد منتجات معتمدة محفوظة بعد. قائمة المراجعة لم تُحذف؛ حمّلها من زر «تحميل قائمة المراجعة» ثم اضغط «حفظ التعديلات ونشرها فوراً».");
        return;
      }
      // Alphabetize only the approved catalog view. Keep every supplier product
      // separate and use its ID as the stable identity, even for duplicate names.
      const displayProducts = kind === "approved"
        ? [...parsed].sort((a, b) =>
            a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true }) ||
            a.supplierPrice - b.supplierPrice ||
            a.id.localeCompare(b.id, "en")
          )
        : parsed;
      setProducts(displayProducts);
      setShowingDiscoveredProducts(false);
      setSelectedIds(displayProducts.map(product => product.id).filter(Boolean));
      setProductPercents(Object.fromEntries(displayProducts.map((p: any) => [p.id, p.profitPercent == null ? "" : String(p.profitPercent)])));
      setCustomerPriceOverrides(kind === "approved" ? Object.fromEntries(displayProducts.filter(p => Number.isFinite(p.customerPrice) && Number(p.customerPrice) > 0).map(p => [p.id, String(p.customerPrice)])) : {});
      setExistingCount(displayProducts.length);
      const pricing = result.data?.pricing || {};
      if (kind === "approved" && result.data?.pricing) {
        setMode(pricing.mode === "per_product" ? "per_product" : "global");
        if (pricing.globalProfitPercent != null) setGlobalPercent(String(pricing.globalProfitPercent));
      }
      if (kind === "draft") {
        setCustomerPriceOverrides({});
        setMode("global");
        setGlobalPercent(current => current.trim() ? current : "20");
      }
      setNotice(kind === "draft"
        ? "تم تحميل " + parsed.length + " منتجاً من قائمة المراجعة الخاصة على GitHub. " +
          (supplierCurrency ? "العملة (" + supplierCurrency + ") — المصدر: " + (currencySource === "api_profile" ? "استجابة API" : currencySource === "api_products" ? "بيانات المنتجات من API" : currencySource === "server_default" || currencySource === "unavailable" ? "العملة الافتراضية المعتمدة للمتجر (TRY)" : "إعداد عملة الحساب على Render").toString() + ". تم تعبئة المنتجات التي كانت عملتها فارغة؛ لم تتغير أسعار المورد أو نسب الربح."
            : "تم استخدام عملة حساب المورد المعتمدة TRY للمنتجات التي لم تتضمن رمز عملة.")
        : "تم تحميل " + parsed.length + " منتجاً من ملف المنتجات المعتمدة الخاص على GitHub.");
    } catch (err) { setError(err instanceof Error ? err.message : "تعذر تحميل القائمة المحفوظة."); }
    finally { setLoading(false); }
  }

  function exportApproved() {
    setError(""); setNotice("");
    const chosen = products.filter(product => selectedIds.includes(product.id));
    if (!chosen.length) { setError("حدد منتجاً واحداً على الأقل."); return; }
    const invalid: string[] = [];
    const approved: ApprovedProduct[] = chosen.map(product => {
      const rawPercent = mode === "global" ? globalPercent : (productPercents[product.id] ?? "");
      const percent = Number(rawPercent);
      const overrideRaw = customerPriceOverrides[product.id];
      const canCalculate = Number.isFinite(percent) && percent >= 0 && percent <= 500 &&
        isValidCatalogSupplierPrice(product.supplierPrice);
      const computedCustomerPrice = overrideRaw == null || overrideRaw.trim() === ""
        ? (canCalculate ? calculateCatalogPrice(product.supplierPrice, percent) : NaN) : Number(overrideRaw);
      if (!product.id || !product.name || !product.available || !isValidCatalogSupplierPrice(product.supplierPrice) ||
          !product.currency || !Number.isFinite(percent) || rawPercent.trim() === "" || percent < 0 || percent > 500 ||
          !Number.isFinite(computedCustomerPrice) || computedCustomerPrice <= 0) {
        invalid.push(product.name || product.id || "منتج بدون معرّف");
        return null as any;
      }
      const customerPrice = overrideRaw == null || overrideRaw.trim() === "" ? calculateCatalogPrice(product.supplierPrice, percent) : Number(Number(overrideRaw).toFixed(6));
      return { ...product, profitPercent: percent, customerPrice };
    }).filter(Boolean);
    if (invalid.length) {
      setError("لم يتم تجهيز الملف. تأكد من توفر المنتج وإدخال سعر المورد وعملته ونسبة ربح صحيحة (0–500%) لهذه المنتجات: " + invalid.slice(0, 8).join("، ") + (invalid.length > 8 ? " وغيرها." : "."));
      return;
    }
    const output = {
      schemaVersion: 1,
      provider: "alayhamcell",
      updatedAt: new Date().toISOString(),
      pricing: {
        mode,
        ...(mode === "global" ? { globalProfitPercent: Number(globalPercent) } : {})
      },
      products: approved.map(product => ({
        id: product.id,
        providerProductId: product.id,
        name: product.name,
        nameAr: product.nameAr || "",
        category: product.category,
        imageUrl: product.imageUrl || "",
        supplierPrice: product.supplierPrice,
        basePrice: product.basePrice ?? null,
        currency: product.currency,
        customerPrice: product.customerPrice,
        // Keep the resolved margin on every product: server validation requires it
        // even when the selected policy is global, while pricing.mode records the policy.
        profitPercent: product.profitPercent,
        available: product.available,
        productType: product.productType || "",
        parentId: product.parentId || "",
        params: product.params ?? null,
        qtyValues: product.qtyValues ?? null
      }))
    };
    const blob = new Blob([JSON.stringify(output, null, 2) + "\n"], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = "approved-products.json";
    document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
    setNotice("تم تجهيز ملف JSON وفيه " + approved.length + " منتج معتمد. استبدل به platform/public/catalog/approved-products.json في فرع المشروع ليدخل ضمن مراجعة GitHub. لم يتم النشر أو تعديل Firebase.");
  }

  return <>
    <h3>كتالوج AlayhamCell — اعتماد انتقائي</h3>
    <section className="page-card">
      <h4>مصدر المنتجات</h4>
      <p className="muted">يجلب الاتصال المباشر المنتجات عبر خادم Render بعد التحقق من هوية المدير وقائمة السماح على الخادم. مفتاح المورد لا يصل إلى المتصفح، ولا تُقرأ مستندات Firestore لهذا التحقق. الجلب للعرض فقط ولا يعتمد المنتجات أو يحفظها.</p>
      <div className="service-actions">
        <button type="button" disabled={loading || !user} onClick={() => void fetchSupplierCatalog()}>{loading ? "جارٍ الاتصال بالمورد..." : "جلب كتالوج المورد مباشرة"}</button>
        <button type="button" className="secondary" disabled={loading || !user} onClick={() => void discoverNewSupplierProducts()}>{loading ? "جارٍ فحص المنتجات..." : "فحص المنتجات الجديدة فقط"}</button>
        <button type="button" className="secondary" disabled={loading || !user} onClick={() => void refreshApprovedPricesFromSupplier()}>{loading ? "جارٍ تحديث الأسعار..." : "تحديث أسعار الخدمات المعتمدة حسب المورد"}</button>
        <label className="secondary small">استيراد ملف كتالوج المورد JSON<input type="file" accept=".json,application/json" onChange={event => { void importSupplierFile(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>
        
      </div>
      <p className="muted">المنتجات الموجودة حالياً في ملف الاعتماد: {existingCount.toLocaleString("ar")}.</p>
      {discoverySummary && <p className="muted">{discoverySummary}</p>}
      {discoveredPriceChanges.length > 0 && <div className="page-card">
        <h4>تغييرات أسعار الخدمات الموجودة ({discoveredPriceChanges.length})</h4>
        <p className="muted">هذه خدمات موجودة بنفس معرّف المورد؛ لم تُصنّف كمنتجات جديدة، ولم يتم تعديل سعر المورد أو سعر العميل في ملف الاعتماد ولم يتم حفظ أي شيء. لمراجعة التحديث الفعلي استخدم زر «تحديث أسعار الخدمات المعتمدة حسب المورد» بشكل منفصل.</p>
        <div className="table-wrap"><table><thead><tr><th>الخدمة</th><th>معرّف المورد</th><th>السعر السابق</th><th>السعر الحالي</th><th>العملة</th></tr></thead>
          <tbody>{discoveredPriceChanges.map(change => <tr key={change.id}>
            <td>{change.name || "بدون اسم"}</td><td>{change.id}</td>
            <td>{money(change.oldSupplierPrice, "")}</td><td>{money(change.newSupplierPrice, "")}</td><td>{change.currency || "TRY"}</td>
          </tr>)}</tbody></table></div>
      </div>}
      <p className="muted">فحص المنتجات الجديدة يقارن معرّفات المورد فقط بملف المنتجات المعتمدة على فرع catalog-data. ويعرض تغييرات أسعار المعرّفات الموجودة في قائمة منفصلة دون تطبيقها. لا يعتمد على تشابه الأسماء، ولا يضيف منتجات تلقائياً. عند الفحص ستظهر النتائج الجديدة وحدها في الجدول؛ حمّل المنتجات المعتمدة مجدداً للعودة إلى قائمتك الحالية.</p>
      <div className="service-actions">
        <button type="button" disabled={loading || !user} onClick={() => void publishApprovedCatalog()}>{loading ? "جارٍ تحديث كتالوج العملاء..." : "نشر / تحديث الكتالوج للعملاء"}</button>
      </div>
      <p className="muted">تحديث الأسعار يجلب الأسعار الحالية من المورد، ويحدّث تكلفة الخدمات المعتمدة المطابقة فقط، ثم يعيد حساب سعر البيع وفق نسبة الربح المحفوظة لكل خدمة وينشرها. الخدمات المفقودة أو غير المتاحة لا تُحذف ولا تتغير. لا تتم قراءة أو كتابة Firestore.</p>
      <p className="muted">هذا التحديث يدوي عند الضغط، وليس مزامنة دورية في الخلفية. كما يعيد السعر اليدوي إلى معادلة نسبة الربح لضمان ثبات هامشك.</p>
    </section>
    <section className="page-card">
      <h4>سياسة الربح</h4>
      <div className="two">
        <label className="checkbox-label"><input type="radio" name="approved-pricing-mode" checked={mode === "global"} onChange={() => setMode("global")} /> نسبة موحدة لكل المنتجات المحددة</label>
        <label className="checkbox-label"><input type="radio" name="approved-pricing-mode" checked={mode === "per_product"} onChange={() => setMode("per_product")} /> نسبة مستقلة لكل منتج</label>
      </div>
      {mode === "global" ? <label>نسبة الربح العامة (%)<input type="number" min="0" max="500" step="0.01" value={globalPercent} onChange={event => { setGlobalPercent(event.target.value); setCustomerPriceOverrides({}); }} placeholder="مثال: 20" /></label>
        : <p className="muted">أدخل نسبة الربح بجانب كل منتج تريد اعتماده. لا تُستخدم النسبة العامة في هذا الوضع.</p>}
      <p className="muted">سعر العميل = سعر المورد × (1 + نسبة الربح ÷ 100). العملة الافتراضية المؤكدة لحساب المورد هي TRY؛ وتُستخدم تلقائياً إذا خلا سجل المنتج من رمز العملة.</p>
    </section>
    <section className="page-card">
      <h4>استعراض واختيار المنتجات</h4>
      <div className="two">
        <label>بحث بالاسم أو المعرّف أو النوع<input type="search" value={search} onChange={event => { setSearch(event.target.value); setCurrentPage(1); }} placeholder="ابحث عن منتج..." /></label>
        <label>القسم<select value={category} onChange={event => { setCategory(event.target.value); setCurrentPage(1); }}><option value="all">كل الأقسام</option>{categories.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      </div>
      <div className="admin-orders-total">
        <strong>المنتجات: {visibleProducts.length} · المحدد: {products.filter(product => selectedIds.includes(product.id)).length}</strong>
        <button type="button" className="secondary small" disabled={!visibleProducts.length} onClick={() => setSelectedIds(current => Array.from(new Set([...current, ...visibleProducts.filter(p => p.available).map(p => p.id).filter(Boolean)])))}>تحديد النتائج الظاهرة</button>
        <button type="button" className="secondary small" onClick={() => setSelectedIds([])}>إلغاء التحديد</button>
      </div>
      {visibleProducts.length > 0 && <div className="service-actions" aria-label="التنقل بين صفحات المنتجات">
        <button type="button" className="secondary small" disabled={safePage <= 1} onClick={() => setCurrentPage(page => Math.max(1, page - 1))}>الصفحة السابقة</button>
        <span className="muted">صفحة {safePage} من {totalPages} · عرض {Math.min(pageSize, visibleProducts.length - (safePage - 1) * pageSize)} من {visibleProducts.length} منتجاً (50 كحد أقصى)</span>
        <button type="button" className="secondary small" disabled={safePage >= totalPages} onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))}>الصفحة التالية</button>
      </div>}
      {products.length ? <div className="table-wrap"><table><thead><tr><th>اختيار</th><th>المنتج الأصلي</th><th>سعر المورد (price)</th><th>السعر الأساسي (base_price)</th><th>العملة</th><th>نسبة الربح</th><th>سعر العميل (قابل للتعديل)</th><th>التوفر</th></tr></thead>
        <tbody>{paginatedProducts.map(product => {
          const rawPercent = mode === "global" ? globalPercent : productPercents[product.id] ?? "";
          const percent = Number(rawPercent);
          const autoPrice = rawPercent.trim() !== "" && Number.isFinite(percent) && percent >= 0 && percent <= 500 && isValidCatalogSupplierPrice(product.supplierPrice) ? calculateCatalogPrice(product.supplierPrice, percent) : NaN;
          const overrideRaw = customerPriceOverrides[product.id];
          const effectivePrice = overrideRaw == null || overrideRaw.trim() === "" ? autoPrice : Number(overrideRaw);
          const valid = rawPercent.trim() !== "" && Number.isFinite(percent) && percent >= 0 && percent <= 500 && isValidCatalogSupplierPrice(product.supplierPrice) && Boolean(product.currency) && Number.isFinite(effectivePrice) && effectivePrice > 0;
          const customerPrice = valid ? effectivePrice : null;
          return <tr key={product.id || product.name}>
            <td><input type="checkbox" aria-label={"اختيار " + product.name} checked={selectedIds.includes(product.id)} disabled={!product.id || !isValidCatalogSupplierPrice(product.supplierPrice) || (!product.available && !selectedIds.includes(product.id))} onChange={event => setSelectedIds(current => event.target.checked ? Array.from(new Set([...current, product.id])) : current.filter(id => id !== product.id))} /></td>
            <td>
              <strong>{product.name || "بدون اسم"}</strong>
              {duplicateNameInfo.has(product.id) && <div className="muted" role="note">
                ⚠ اسم مكرر ({duplicateNameInfo.get(product.id)!.count})
                {duplicateNameInfo.get(product.id)!.pricesDiffer ? " — أسعار مختلفة" : " — السعر متطابق"}
              </div>}
              <div className="muted">{product.category} · {product.id || "بلا معرّف"}</div>
              {!showingDiscoveredProducts && <button type="button" className="secondary small" disabled={loading || !user || !product.id} onClick={() => void removeApprovedProduct(product)}>إزالة من كتالوج العملاء</button>}
            </td>
            <td>{isValidCatalogSupplierPrice(product.supplierPrice) ? money(product.supplierPrice, "") : "سعر غير صالح (يجب أن يكون أكبر من 0 ولا يتجاوز 100,000,000)"}</td>
            <td>{product.basePrice != null && Number.isFinite(product.basePrice) ? money(product.basePrice, "") : "غير متوفر من المورد"}</td>
            <td>{product.currency || "عملة غير محددة"}</td>
            <td>{mode === "global" ? (globalPercent ? globalPercent + "%" : "مطلوب") : <input aria-label={"نسبة ربح " + product.name} type="number" min="0" max="500" step="0.01" value={productPercents[product.id] ?? ""} onChange={event => { setProductPercents(current => ({ ...current, [product.id]: event.target.value })); setCustomerPriceOverrides(current => { const next = { ...current }; delete next[product.id]; return next; }); }} placeholder="النسبة %" />}</td>
            <td><input aria-label={"سعر العميل " + product.name} type="number" min="0.000001" step="0.000001" value={customerPriceOverrides[product.id] ?? (customerPrice === null ? "" : String(Number(customerPrice.toFixed(6))))} onChange={event => setCustomerPriceOverrides(current => { const next = { ...current }; if (event.target.value.trim() === "") delete next[product.id]; else next[product.id] = event.target.value; return next; })} placeholder={customerPrice === null ? "أدخل سعر العميل" : String(Number(customerPrice.toFixed(6)))} /><div className="muted">{customerPrice === null ? "أدخل نسبة الربح وسعر صالح" : "السعر المحسوب تلقائياً عند ترك الحقل دون تعديل"}</div></td>
            <td>{product.available ? "متاح" : "غير متاح"}</td>
          </tr>;
        })}</tbody></table></div> : <p className="muted">لا توجد منتجات معروضة حالياً. استخدم «جلب كتالوج المورد مباشرة» أو «تحميل قائمة المراجعة» لعرض المنتجات.</p>}
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}
      <div className="service-actions">
        <button type="button" className="secondary" disabled={loading || !products.some(product => selectedIds.includes(product.id))} onClick={() => void saveDraftSelection()}>حفظ المحدد في قائمة المراجعة ({products.filter(product => selectedIds.includes(product.id)).length})</button>
        <button type="button" disabled={loading || !products.some(product => selectedIds.includes(product.id))} onClick={() => void saveApprovedSelection()}>حفظ التعديلات ونشرها فوراً ({products.filter(product => selectedIds.includes(product.id)).length})</button>
        <button type="button" className="secondary" disabled={loading} onClick={() => void loadSavedCatalog("draft")}>تحميل قائمة المراجعة</button>
        <button type="button" className="secondary" disabled={loading} onClick={() => void loadSavedCatalog("approved")}>تحميل المنتجات المعتمدة</button>
        <button type="button" className="secondary" disabled={!products.some(product => selectedIds.includes(product.id))} onClick={exportApproved}>تصدير ملف JSON محلياً</button>
      </div>
      <p className="muted">حفظ التعديلات يحدّث الخدمات المحددة فقط داخل ملف الاعتماد، ويحافظ على بقية الخدمات. زر «إزالة من كتالوج العملاء» يحذف الخدمة المحددة من ملف الاعتماد وينشر النسخة الجديدة فوراً؛ لا يحذف الطلبات السابقة أو حسابات العملاء أو الأرصدة، ولا يستخدم Firestore.</p>
    </section>
    <section className="page-card">
      <h4>تعديل الأسعار مباشرة</h4>
      <p className="muted">لتعديل سعر خدمة موجودة: اضغط «تحميل المنتجات المعتمدة»، غيّر سعر العميل، حدّد الخدمة، ثم اضغط «حفظ التعديلات ونشرها فوراً». لا يلزم جلب المورد أو إعادة اعتماد بقية المنتجات. نشر الأسعار يحدّث نسخة الخادم ولا يقرأ أو يكتب Firestore.</p>
    </section>
  </>;
}
