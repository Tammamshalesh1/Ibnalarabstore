import { useMemo, useState } from "react";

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

  const categories = useMemo(() => Array.from(new Set(products.map(p => p.category).filter(Boolean))).sort(), [products]);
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
      const currencySource = result?.currencySource === "api_profile" ? "استجابة الملف الشخصي من API"
        : result?.currencySource === "api_products" ? "استجابة المنتجات من API"
        : result?.currencySource === "account_setting" ? "إعداد عملة الحساب على Render (مبني على الرمز الظاهر بحساب المورد)" : "غير متاح";
      setNotice("تم جلب " + parsed.length + " منتجاً مباشرة من المورد. العملة: " + (supplierCurrency || "غير محددة") + " — المصدر: " + currencySource + ". سعر المورد مأخوذ من price، والسعر الأساسي محفوظ منفصلاً من base_price. لم يتم حفظ شيء في Firebase.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر الاتصال بمورّد AlayhamCell.");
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

  async function refreshApprovedCatalog() {
    if (!user) { setError("سجّل الدخول بحساب المدير أولاً."); return; }
    setLoading(true); setError(""); setNotice("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell/refresh-approved", {
        method: "POST",
        headers: { Authorization: "Bearer " + idToken, Accept: "application/json" },
        cache: "no-store"
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true || result?.synced !== true) {
        throw new Error(result?.error || "تعذرت مزامنة الخدمات المعتمدة مع المورد.");
      }
      const saved = await catalogFileRequest("approved", "GET");
      const parsed = parseProducts(saved.data);
      setProducts(parsed);
      setExistingCount(parsed.length);
      setSelectedIds(parsed.filter((product: CatalogProduct) => product.available).map((product: CatalogProduct) => product.id).filter(Boolean));
      const pricing = saved.data?.pricing || {};
      setMode(pricing.mode === "per_product" ? "per_product" : "global");
      setGlobalPercent(pricing.globalProfitPercent == null ? "" : String(pricing.globalProfitPercent));
      setProductPercents(Object.fromEntries(parsed.map((product: CatalogProduct) => [product.id, product.profitPercent == null ? "" : String(product.profitPercent)])));
      setCustomerPriceOverrides(Object.fromEntries(parsed.filter((product: CatalogProduct) => Number.isFinite(product.customerPrice) && Number(product.customerPrice) > 0).map((product: CatalogProduct) => [product.id, String(product.customerPrice)])));
      setNotice("اكتملت مزامنة الخدمات التي اعتمدتها فقط: " +
        Number(result.eligibleToOrder).toLocaleString("ar") + " صالحة للطلب، و" +
        Number(result.unavailable).toLocaleString("ar") + " غير متاحة أو سعرها أعلى من سعر العميل أو بيانات كميتها غير مدعومة. " +
        "لم تتم مزامنة بقية منتجات المورد ولم يتم الوصول إلى Firestore.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذرت مزامنة الخدمات المعتمدة.");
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
    if (!chosen.length) { setError("حدد المنتجات التي وافقت عليها."); return; }
    const invalid: string[] = [];
    const approved = chosen.map(product => {
      const rawPercent = mode === "global" ? globalPercent : (productPercents[product.id] ?? "");
      const percent = Number(rawPercent);
      const overrideRaw = customerPriceOverrides[product.id];
      const computedCustomerPrice = overrideRaw == null || overrideRaw.trim() === ""
        ? product.supplierPrice * (1 + percent / 100) : Number(overrideRaw);
      if (!product.id || !product.name || !product.available ||
          !Number.isFinite(product.supplierPrice) || product.supplierPrice <= 0 || !product.currency ||
          !Number.isFinite(percent) || rawPercent.trim() === "" || percent < 0 || percent > 500 ||
          !Number.isFinite(computedCustomerPrice) || computedCustomerPrice <= 0) {
        invalid.push(product.name || product.id || "منتج بدون معرّف"); return null;
      }
      return {
        id: product.id, providerProductId: product.id, name: product.name, nameAr: product.nameAr,
        category: product.category, imageUrl: product.imageUrl || "", supplierPrice: product.supplierPrice, basePrice: product.basePrice ?? null,
        currency: product.currency, customerPrice: Number(computedCustomerPrice.toFixed(6)),
        profitPercent: percent, available: product.available, productType: product.productType || "",
        parentId: product.parentId || "", params: product.params ?? null, qtyValues: product.qtyValues ?? null
      };
    }).filter(Boolean);
    if (invalid.length) {
      const missingCurrency = chosen.filter(product => !product.currency).map(product => product.name || product.id);
      const missingPrice = chosen.filter(product => !Number.isFinite(product.supplierPrice) || product.supplierPrice <= 0).map(product => product.name || product.id);
      const missingProfit = chosen.filter(product => {
        const raw = mode === "global" ? globalPercent : (productPercents[product.id] ?? "");
        const value = Number(raw);
        return raw == null || raw.trim() === "" || !Number.isFinite(value) || value < 0 || value > 500;
      }).map(product => product.name || product.id);
      const reasons = [
        missingCurrency.length ? "عملة غير محددة: " + missingCurrency.slice(0, 4).join("، ") : "",
        missingPrice.length ? "سعر مورد غير صالح: " + missingPrice.slice(0, 4).join("، ") : "",
        missingProfit.length ? "نسبة ربح ناقصة أو غير صحيحة: " + missingProfit.slice(0, 4).join("، ") : ""
      ].filter(Boolean);
      setError("لم يتم الاعتماد. " + reasons.join(" | ") + (reasons.length ? "." : " تحقق من توفر المنتج وسعر العميل."));
      return;
    }
    setLoading(true); setError(""); setNotice("");
    try {
      const payload = { schemaVersion: 1, provider: "alayhamcell", updatedAt: new Date().toISOString(),
        pricing: { mode, ...(mode === "global" ? { globalProfitPercent: Number(globalPercent) } : {}) }, products: approved };
      const result = await catalogFileRequest("approved", "PUT", payload);
      setNotice("تم استبدال ملف المنتجات المعتمدة وحفظ " + result.count + " منتجاً. هذا اعتماد داخلي فقط؛ لم تُنشر المنتجات للعملاء ولم تُنشأ خدمات أو تُعدّل Firebase.");
    } catch (err) { setError(err instanceof Error ? err.message : "تعذر حفظ المنتجات المعتمدة."); }
    finally { setLoading(false); }
  }

  async function loadSavedCatalog(kind: "draft" | "approved") {
    setLoading(true); setError(""); setNotice("");
    try {
      const result = await catalogFileRequest(kind, "GET");
      const supplierCurrency = kind === "draft" ? (String(result?.supplierCurrency || "TRY").trim().toUpperCase() || "TRY") : "TRY";
      const currencySource = kind === "draft" ? String(result?.currencySource || "unavailable") : "";
      const parsed = parseProducts(result.data, supplierCurrency);
      if (kind === "approved" && parsed.length === 0) {
        setError("لا توجد منتجات معتمدة محفوظة بعد. قائمة المراجعة لم تُحذف؛ حمّلها من زر «تحميل قائمة المراجعة» ثم اضغط «اعتماد المحدد وحفظه للنشر لاحقاً».");
        return;
      }
      setProducts(parsed);
      setSelectedIds(parsed.map(product => product.id).filter(Boolean));
      setProductPercents(Object.fromEntries(parsed.map((p: any) => [p.id, p.profitPercent == null ? "" : String(p.profitPercent)])));
      setCustomerPriceOverrides(kind === "approved" ? Object.fromEntries(parsed.filter(p => Number.isFinite(p.customerPrice) && Number(p.customerPrice) > 0).map(p => [p.id, String(p.customerPrice)])) : {});
      setExistingCount(parsed.length);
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
      const computedCustomerPrice = overrideRaw == null || overrideRaw.trim() === ""
        ? product.supplierPrice * (1 + percent / 100) : Number(overrideRaw);
      if (!product.id || !product.name || !product.available || !Number.isFinite(product.supplierPrice) || product.supplierPrice <= 0 ||
          !product.currency || !Number.isFinite(percent) || rawPercent.trim() === "" || percent < 0 || percent > 500 ||
          !Number.isFinite(computedCustomerPrice) || computedCustomerPrice <= 0) {
        invalid.push(product.name || product.id || "منتج بدون معرّف");
        return null as any;
      }
      const customerPrice = Number((overrideRaw == null || overrideRaw.trim() === "" ? product.supplierPrice * (1 + percent / 100) : Number(overrideRaw)).toFixed(6));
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
        <label className="secondary small">استيراد ملف كتالوج المورد JSON<input type="file" accept=".json,application/json" onChange={event => { void importSupplierFile(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>
        
      </div>
      <p className="muted">المنتجات الموجودة حالياً في ملف الاعتماد: {existingCount.toLocaleString("ar")}.</p>
      <div className="service-actions">
        <button type="button" className="secondary" disabled={loading || !user || existingCount === 0} onClick={() => void refreshApprovedCatalog()}>{loading ? "جارٍ مزامنة الخدمات المعتمدة..." : "مزامنة الخدمات المعتمدة مع المورد"}</button>
        <button type="button" disabled={loading || !user} onClick={() => void publishApprovedCatalog()}>{loading ? "جارٍ تحديث كتالوج العملاء..." : "نشر / تحديث الكتالوج للعملاء"}</button>
      </div>
      <p className="muted">المزامنة تحدث المنتجات المعتمدة فقط من AlayhamCell وتحفظ حالة التوفر وسعر المورد في الملف الخاص، ثم يمكنك نشر النسخة للعملاء. لا تستورد بقية الكاتالوج ولا تقرأ أو تكتب Firestore.</p>
    </section>
    <section className="page-card">
      <h4>سياسة الربح</h4>
      <div className="two">
        <label className="checkbox-label"><input type="radio" name="approved-pricing-mode" checked={mode === "global"} onChange={() => setMode("global")} /> نسبة موحدة لكل المنتجات المحددة</label>
        <label className="checkbox-label"><input type="radio" name="approved-pricing-mode" checked={mode === "per_product"} onChange={() => setMode("per_product")} /> نسبة مستقلة لكل منتج</label>
      </div>
      {mode === "global" ? <label>نسبة الربح العامة (%)<input type="number" min="0" max="500" step="0.01" value={globalPercent} onChange={event => setGlobalPercent(event.target.value)} placeholder="مثال: 20" /></label>
        : <p className="muted">أدخل نسبة الربح بجانب كل منتج تريد اعتماده. لا تُستخدم النسبة العامة في هذا الوضع.</p>}
      <p className="muted">سعر العميل = سعر المورد × (1 + نسبة الربح ÷ 100). العملة الافتراضية المؤكدة لحساب المورد هي TRY؛ وتُستخدم تلقائياً إذا خلا سجل المنتج من رمز العملة.</p>
    </section>
    <section className="page-card">
      <h4>استعراض واختيار المنتجات</h4>
      <div className="two">
        <label>بحث بالاسم أو المعرّف أو النوع<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="ابحث عن منتج..." /></label>
        <label>القسم<select value={category} onChange={event => setCategory(event.target.value)}><option value="all">كل الأقسام</option>{categories.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      </div>
      <div className="admin-orders-total">
        <strong>المنتجات: {visibleProducts.length} · المحدد: {products.filter(product => selectedIds.includes(product.id)).length}</strong>
        <button type="button" className="secondary small" disabled={!visibleProducts.length} onClick={() => setSelectedIds(current => Array.from(new Set([...current, ...visibleProducts.filter(p => p.available).map(p => p.id).filter(Boolean)])))}>تحديد النتائج الظاهرة</button>
        <button type="button" className="secondary small" onClick={() => setSelectedIds([])}>إلغاء التحديد</button>
      </div>
      {products.length ? <div className="table-wrap"><table><thead><tr><th>اختيار</th><th>المنتج الأصلي</th><th>سعر المورد (price)</th><th>السعر الأساسي (base_price)</th><th>العملة</th><th>نسبة الربح</th><th>سعر العميل (قابل للتعديل)</th><th>التوفر</th></tr></thead>
        <tbody>{visibleProducts.map(product => {
          const rawPercent = mode === "global" ? globalPercent : productPercents[product.id] ?? "";
          const percent = Number(rawPercent);
          const autoPrice = product.supplierPrice * (1 + percent / 100);
          const overrideRaw = customerPriceOverrides[product.id];
          const effectivePrice = overrideRaw == null || overrideRaw.trim() === "" ? autoPrice : Number(overrideRaw);
          const valid = rawPercent.trim() !== "" && Number.isFinite(percent) && percent >= 0 && percent <= 500 && Number.isFinite(product.supplierPrice) && product.supplierPrice > 0 && Boolean(product.currency) && Number.isFinite(effectivePrice) && effectivePrice > 0;
          const customerPrice = valid ? effectivePrice : null;
          return <tr key={product.id || product.name}>
            <td><input type="checkbox" aria-label={"اختيار " + product.name} checked={selectedIds.includes(product.id)} disabled={!product.id || (!product.available && !selectedIds.includes(product.id))} onChange={event => setSelectedIds(current => event.target.checked ? Array.from(new Set([...current, product.id])) : current.filter(id => id !== product.id))} /></td>
            <td><strong>{product.name || "بدون اسم"}</strong><div className="muted">{product.category} · {product.id || "بلا معرّف"}</div></td>
            <td>{Number.isFinite(product.supplierPrice) ? money(product.supplierPrice, "") : "سعر غير صالح"}</td>
            <td>{product.basePrice != null && Number.isFinite(product.basePrice) ? money(product.basePrice, "") : "غير متوفر من المورد"}</td>
            <td>{product.currency || "عملة غير محددة"}</td>
            <td>{mode === "global" ? (globalPercent ? globalPercent + "%" : "مطلوب") : <input aria-label={"نسبة ربح " + product.name} type="number" min="0" max="500" step="0.01" value={productPercents[product.id] ?? ""} onChange={event => setProductPercents(current => ({ ...current, [product.id]: event.target.value }))} placeholder="النسبة %" />}</td>
            <td><input aria-label={"سعر العميل " + product.name} type="number" min="0.000001" step="0.000001" value={customerPriceOverrides[product.id] ?? (customerPrice === null ? "" : String(Number(customerPrice.toFixed(6))))} onChange={event => setCustomerPriceOverrides(current => { const next = { ...current }; if (event.target.value.trim() === "") delete next[product.id]; else next[product.id] = event.target.value; return next; })} placeholder={customerPrice === null ? "أدخل سعر العميل" : String(Number(customerPrice.toFixed(6)))} /><div className="muted">{customerPrice === null ? "أدخل نسبة الربح وسعر صالح" : "السعر المحسوب تلقائياً عند ترك الحقل دون تعديل"}</div></td>
            <td>{product.available ? "متاح" : "غير متاح"}</td>
          </tr>;
        })}</tbody></table></div> : <p className="muted">لا توجد منتجات معروضة حالياً. استخدم «جلب كتالوج المورد مباشرة» أو «تحميل قائمة المراجعة» لعرض المنتجات.</p>}
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}
      <div className="service-actions">
        <button type="button" className="secondary" disabled={loading || !products.some(product => selectedIds.includes(product.id))} onClick={() => void saveDraftSelection()}>حفظ المحدد في قائمة المراجعة ({products.filter(product => selectedIds.includes(product.id)).length})</button>
        <button type="button" disabled={loading || !products.some(product => selectedIds.includes(product.id))} onClick={() => void saveApprovedSelection()}>اعتماد المحدد وحفظه للنشر لاحقاً ({products.filter(product => selectedIds.includes(product.id)).length})</button>
        <button type="button" className="secondary" disabled={loading} onClick={() => void loadSavedCatalog("draft")}>تحميل قائمة المراجعة</button>
        <button type="button" className="secondary" disabled={loading} onClick={() => void loadSavedCatalog("approved")}>تحميل المنتجات المعتمدة</button>
        <button type="button" className="secondary" disabled={!products.some(product => selectedIds.includes(product.id))} onClick={exportApproved}>تصدير ملف JSON محلياً</button>
      </div>
      <p className="muted">الحفظ يستبدل الملف السابق بالكامل. ملفا المراجعة والاعتماد خاصان في GitHub ضمن مجلد data، ولا ينشر الاعتماد المنتجات للعملاء تلقائياً.</p>
    </section>
    <section className="page-card">
      <h4>ما الذي لم يُفعّل بعد؟</h4>
      <p className="muted">تُزامن الخدمات التي اعتمدتها فقط. الأنواع package وamount وspecificPackage تصبح قابلة للطلب عندما تكون بيانات المورد وخيارات الكمية قابلة للتحقق؛ أي بنية كمية غير مدعومة تبقى غير متاحة بدلاً من إرسال طلب غير صحيح. المزامنة لا تستخدم مجموعة services في Firestore.</p>
    </section>
  </>;
}
