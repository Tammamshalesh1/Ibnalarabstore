import { useEffect, useMemo, useState } from "react";
import { isValidCatalogSupplierPrice } from "../../shared/pricing-core.mjs";

type RawProduct = Record<string, unknown>;
type SupplierAccountSnapshot = { name: string | null; balance: string; currency: string; updatedAt: string };
type CatalogProduct = {
  id: string;
  name: string;
  nameAr: string;
  category: string;
  supplierPrice: number | string;
  basePrice?: number | null;
  currency: string;
  imageUrl: string;
  available: boolean;
  productType: string;
  parentId: string;
  params: unknown;
  qtyValues: unknown;
  raw: RawProduct;
};

const API = "https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell/";
const PAGE_SIZE = 15;

function supplierPriceValue(item: RawProduct): unknown {
  for (const key of ["price", "supplierPrice", "supplier_price"]) {
    const value = item[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return undefined;
}

function hasPrice(item: RawProduct): boolean {
  return supplierPriceValue(item) !== undefined;
}

function isExcludedCarrierCategory(value: unknown) {
  const normalized = String(value ?? "").normalize("NFKC").toLocaleLowerCase("tr-TR")
    .replace(/[ü]/g, "u").replace(/[ö]/g, "o").replace(/[ş]/g, "s")
    .replace(/[ç]/g, "c").replace(/[ğ]/g, "g").replace(/ı/g, "i")
    .replace(/[أإآ]/g, "ا").replace(/ـ/g, "");
  const latin = normalized.replace(/[^a-z0-9]/g, "");
  const arabic = normalized.replace(/\s+/g, "").replace(/[.,:;_\-]/g, "");
  return /turkcell|turktelekom|turktelecom/.test(latin) ||
    /(?:تركسل|تركسيل|توركسل|توركسيل|تروكسل|تروكسيل|تركتليكوم|تركتيليكوم|تركتيلكوم|تركتليكم|توركتليكوم|توركتيلكوم|توركتليكم|توركتيليكوم|توركتيليكم|ترکسل|ترکسیل|ترکتيليکوم|تورکتيليکوم)/.test(arabic);
}

function parseProducts(payload: unknown): CatalogProduct[] {
  const data = payload as any;
  const rows = Array.isArray(data) ? data
    : Array.isArray(data?.products) ? data.products
    : Array.isArray(data?.data) ? data.data
    : Array.isArray(data?.items) ? data.items : [];
  return rows.filter((item: RawProduct) => ![
    item.category_name, item.categor_name, item.category, item.categoryName,
    item.parent_category_name, item.parentCategoryName, item.parent_category, item.parentCategory,
    item.name, item.title, item.product_name, item.nameAr, item.name_ar
  ].some(isExcludedCarrierCategory)).map((item: RawProduct, index: number) => {
    const id = String(item.id ?? item.serviceId ?? item.service_id ?? item.providerProductId ?? item.provider_product_id ?? item.productId ?? item.product_id ?? item.productCode ?? item.product_code ?? "").trim();
    const price = supplierPriceValue(item);
    const base = item.base_price ?? item.basePrice;
    return {
      id: id || "missing-" + index,
      name: String(item.name ?? item.title ?? item.product_name ?? ""),
      nameAr: String(item.nameAr ?? item.name_ar ?? ""),
      category: String(item.category_name ?? item.categor_name ?? item.category ?? item.categoryName ?? "بدون قسم"),
      supplierPrice: price as number | string,
      basePrice: base == null || base === "" ? null : Number(base),
      currency: "TRY",
      imageUrl: String(item.imageUrl ?? item.image_url ?? item.image ?? item.photo_url ?? ""),
      // Supplier rows carry the server's canonical availability decision.
      // Stored draft/approved rows already contain the canonical boolean field.
      // Unknown supplier status is deliberately not treated as available.
      available: item.supplierAvailability === true ||
        (item.supplierAvailability === undefined && item.available === true),
      productType: String(item.product_type ?? item.productType ?? ""),
      parentId: String(item.parent_id ?? item.parentId ?? ""),
      params: item.params ?? null,
      qtyValues: item.qty_values ?? item.qtyValues ?? null,
      raw: item
    };
  });
}

function sortProducts(items: CatalogProduct[]): CatalogProduct[] {
  return [...items].sort((a, b) =>
    a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true }) ||
    Number(a.supplierPrice) - Number(b.supplierPrice)
  );
}

function stableCatalogValue(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableCatalogValue).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value as object).sort().map(key => JSON.stringify(key) + ":" + stableCatalogValue((value as Record<string, unknown>)[key])).join(",") + "}";
  }
  return JSON.stringify(value ?? null) ?? "null";
}

function duplicateServiceKey(product: CatalogProduct): string {
  const name = product.name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  if (!name) return "";
  const raw = product.raw;
  const quantity = product.qtyValues ?? raw.qty_values ?? raw.quantity ?? raw.qty ?? raw.packageQuantity ?? raw.package_quantity ?? null;
  return JSON.stringify([name, stableCatalogValue(quantity)]);
}

function compareSupplierPrice(left: unknown, right: unknown): number {
  const normalize = (value: unknown) => {
    const raw = String(value ?? "").trim();
    const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(raw);
    if (!match || raw.length > 160) return null;
    const exponent = Number(match[4] || 0);
    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 300) return null;
    let digits = (match[2] + (match[3] || "")).replace(/^0+/, "") || "0";
    let scale = (match[3] || "").length - exponent;
    if (scale < 0) { digits += "0".repeat(-scale); scale = 0; }
    while (scale > 0 && digits.endsWith("0")) { digits = digits.slice(0, -1); scale--; }
    return { negative: match[1] === "-" && digits !== "0", digits, scale };
  };
  const a = normalize(left), b = normalize(right);
  if (!a || !b) return Number.POSITIVE_INFINITY;
  if (a.negative !== b.negative) return a.negative ? -1 : 1;
  const scale = Math.max(a.scale, b.scale);
  const x = BigInt(a.digits + "0".repeat(scale - a.scale));
  const y = BigInt(b.digits + "0".repeat(scale - b.scale));
  const result = x < y ? -1 : x > y ? 1 : 0;
  return a.negative ? -result : result;
}

function selectCheapestReviewProducts(products: CatalogProduct[]): CatalogProduct[] {
  const winners = new Map<string, CatalogProduct>();
  const ungrouped: CatalogProduct[] = [];
  for (const product of products) {
    const key = duplicateServiceKey(product);
    const price = product.supplierPrice;
    if (!key) {
      ungrouped.push(product);
      continue;
    }
    const current = winners.get(key);
    if (!current) {
      winners.set(key, product);
      continue;
    }
    const nextIsPriced = Number.isFinite(Number(price)) && Number(price) > 0 && compareSupplierPrice(price, "0") > 0;
    const currentIsPriced = Number.isFinite(Number(current.supplierPrice)) && Number(current.supplierPrice) > 0 &&
      compareSupplierPrice(current.supplierPrice, "0") > 0;
    const comparison = nextIsPriced && currentIsPriced ? compareSupplierPrice(price, current.supplierPrice) : 0;
    if ((nextIsPriced && !currentIsPriced) ||
      (nextIsPriced && currentIsPriced && comparison < 0) ||
      (nextIsPriced === currentIsPriced && comparison === 0 && product.id.localeCompare(current.id) < 0)) {
      winners.set(key, product);
    }
  }
  return [...winners.values(), ...ungrouped].sort((a, b) =>
    a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true }) ||
    Number(a.supplierPrice) - Number(b.supplierPrice)
  );
}

export default function ApprovedAlayhamCatalog({ user, globalSearch = "" }: { user: { uid: string; getIdToken: (forceRefresh?: boolean) => Promise<string> } | null; globalSearch?: string }) {
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [reviewProducts, setReviewProducts] = useState<CatalogProduct[]>([]);
  const [approvedProducts, setApprovedProducts] = useState<CatalogProduct[]>([]);
  const [approvedSelectedIds, setApprovedSelectedIds] = useState<string[]>([]);
  const [approvedSelectedCategories, setApprovedSelectedCategories] = useState<string[]>([]);
  const [expandedApprovedCategories, setExpandedApprovedCategories] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [reviewSelectedIds, setReviewSelectedIds] = useState<string[]>([]);
  const [pageByCategory, setPageByCategory] = useState<Record<string, number>>({});
  const [reviewPage, setReviewPage] = useState(1);
  const [view, setView] = useState<"supplier" | "review" | "approved">("supplier");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [supplierAccount, setSupplierAccount] = useState<SupplierAccountSnapshot | null>(null);
  const [supplierAccountError, setSupplierAccountError] = useState("");

  useEffect(() => {
    if (!user) {
      setSupplierAccount(null);
      setSupplierAccountError("");
      return;
    }
    let stopped = false;
    let controller: AbortController | null = null;
    const connect = async () => {
      while (!stopped) {
        try {
          const token = await user.getIdToken();
          controller = new AbortController();
          const response = await fetch(API + "account/events", {
            headers: { Authorization: "Bearer " + token, Accept: "text/event-stream" },
            cache: "no-store",
            signal: controller.signal
          });
          if (!response.ok || !response.body) throw new Error("تعذر الاتصال بتحديث رصيد المورد.");
          setSupplierAccountError("");
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (!stopped) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            let boundary = buffer.indexOf("\n\n");
            while (boundary >= 0) {
              const event = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              for (const line of event.split("\n")) {
                if (!line.startsWith("data: ")) continue;
                try {
                  const snapshot = JSON.parse(line.slice(6)) as SupplierAccountSnapshot;
                  if (typeof snapshot.balance === "string" && typeof snapshot.currency === "string") {
                    setSupplierAccount(snapshot);
                    setSupplierAccountError("");
                  }
                } catch { /* Ignore malformed stream frames; the next valid frame remains usable. */ }
              }
              boundary = buffer.indexOf("\n\n");
            }
          }
        } catch (err) {
          if (stopped || (err instanceof Error && err.name === "AbortError")) break;
          setSupplierAccountError(err instanceof Error ? err.message : "انقطع اتصال تحديث الرصيد.");
        }
        if (!stopped) await new Promise(resolve => setTimeout(resolve, 2000));
      }
    };
    void connect();
    return () => {
      stopped = true;
      controller?.abort();
    };
  }, [user]);

  const searchTerm = globalSearch.trim().toLocaleLowerCase("ar");
  const matchesSearch = (product: CatalogProduct) => !searchTerm || product.id.toLocaleLowerCase("ar").includes(searchTerm) || product.name.toLocaleLowerCase("ar").includes(searchTerm);
  const visibleProducts = useMemo(() => products.filter(matchesSearch), [products, searchTerm]);
  const visibleReviewProducts = useMemo(() => reviewProducts.filter(matchesSearch), [reviewProducts, searchTerm]);
  const visibleApprovedProducts = useMemo(() => approvedProducts.filter(matchesSearch), [approvedProducts, searchTerm]);
  useEffect(() => {
    setReviewPage(1);
    setPageByCategory({});
  }, [searchTerm]);
  const categories = useMemo(() => Array.from(new Set(visibleProducts.map(p => p.category))).sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })), [visibleProducts]);

  async function request(kind: "draft" | "approved" | "merge" | "publish" | "reset" | "remove", method: "GET" | "PUT" | "POST" | "DELETE", payload?: unknown) {
    if (!user) throw new Error("سجّل الدخول بحساب المدير أولاً.");
    const token = await user.getIdToken();
    const endpoint = API + (kind === "merge" ? "approved/merge" : kind === "remove" ? "approved/remove" : kind === "reset" ? "approved" : kind);
    const response = await fetch(endpoint, {
      method,
      headers: { Authorization: "Bearer " + token, Accept: "application/json", ...(payload !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      cache: "no-store"
    });
    const result = await response.json();
    if (!response.ok || result?.ok !== true) throw new Error(result?.error || "تعذرت العملية.");
    return result;
  }

  async function fetchSupplierCatalog() {
    setLoading(true); setError(""); setNotice("");
    try {
      if (!user) throw new Error("سجّل الدخول بحساب المدير أولاً.");
      const token = await user.getIdToken();
      const response = await fetch(API + "products", { headers: { Authorization: "Bearer " + token, Accept: "application/json" }, cache: "no-store" });
      const result = await response.json();
      if (!response.ok || result?.ok !== true || !Array.isArray(result?.data)) throw new Error(result?.error || "تعذر جلب كاتالوج المورد.");
      const parsed = parseProducts(result.data).filter(product => product.available);
      const [approvedResult, draftResult] = await Promise.all([request("approved", "GET"), request("draft", "GET")]);
      // The approved catalog is the authoritative scope used by automatic supplier sync.
      const savedScope = Array.isArray(approvedResult.data?.selectedCategories)
        ? approvedResult.data.selectedCategories
        : Array.isArray(draftResult.data?.selectedCategories) ? draftResult.data.selectedCategories : [];
      setSelectedCategories(savedScope);
      setProducts(parsed);
      setSelectedIds([]);
      setPageByCategory({});
      setView("supplier");
      setNotice("تم جلب منتجات المورد للعرض والاختيار فقط. اختر الأقسام والمنتجات التي تريد إضافتها إلى قائمة المراجعة؛ لن تُستورد الأقسام غير المحددة.");
    } catch (err) { setError(err instanceof Error ? err.message : "تعذر الاتصال بالمورد."); }
    finally { setLoading(false); }
  }

  async function loadReview() {
    setLoading(true); setError(""); setNotice("");
    try {
      const result = await request("draft", "GET");
      const selectedScope = Array.isArray(result.data?.selectedCategories)
        ? result.data.selectedCategories
        : selectedCategories.length ? selectedCategories : null;
      const scopedRows = parseProducts(result.data).filter(product => !selectedScope || selectedScope.includes(product.category));
      const parsed = scopedRows.filter(product => product.available);
      if (selectedScope) setSelectedCategories(selectedScope);
      setReviewProducts(parsed);
      setReviewPage(1);
      setReviewSelectedIds(parsed.map(p => p.id));
      setView("review");
      setNotice("تظهر في قائمة المراجعة المنتجات التي اخترتها فقط، بما فيها النسخ المتشابهة؛ تُحذف النسخ الأغلى عند اعتماد القائمة.");
    } catch (err) { setError(err instanceof Error ? err.message : "تعذر تحميل قائمة المراجعة."); }
    finally { setLoading(false); }
  }

  async function loadApproved() {
    setLoading(true); setError(""); setNotice("");
    try {
      const result = await request("approved", "GET");
      const parsed = sortProducts(parseProducts(result.data));
      setSelectedCategories(Array.isArray(result.data?.selectedCategories) ? result.data.selectedCategories : []);
      setApprovedProducts(parsed);
      setApprovedSelectedIds([]);
      setApprovedSelectedCategories([]);
      setExpandedApprovedCategories([]);
      setView("approved");
      setNotice("قائمة المنتجات المعتمدة: " + parsed.length.toLocaleString("ar") + " منتجاً. المزامنة التلقائية تراقب الأقسام المختارة فقط وتُنشر الخدمات الجديدة الأرخص ضمنها مباشرة.");
    } catch (err) { setError(err instanceof Error ? err.message : "تعذر تحميل المنتجات المعتمدة."); }
    finally { setLoading(false); }
  }

  async function downloadSelectedToReview() {
    const chosen = products.filter(p => selectedIds.includes(p.id) && p.available && hasPrice(p.raw) && p.id && !p.id.startsWith("missing-"));
    if (!chosen.length) { setError("حدد منتجاً واحداً على الأقل يحتوي على سعر لدى المورد."); return; }
    setLoading(true); setError(""); setNotice("");
    try {
      const current = await request("draft", "GET");
      const currentCategories = Array.isArray(current.data?.selectedCategories) ? current.data.selectedCategories : selectedCategories;
      const categories = Array.from(new Set([...currentCategories, ...selectedCategories, ...chosen.map(p => p.category)]));
      const payload = {
        schemaVersion: 1, provider: "alayhamcell", updatedAt: new Date().toISOString(), selectedCategories: categories,
        products: chosen.map(p => ({
          id: p.id, providerProductId: p.id, name: p.name, nameAr: p.nameAr,
          category: p.category, imageUrl: p.imageUrl, supplierPrice: p.supplierPrice,
          basePrice: p.basePrice ?? null, currency: p.currency, available: p.available,
          productType: p.productType, parentId: p.parentId, params: p.params, qtyValues: p.qtyValues
        }))
      };
      const saved = await request("draft", "PUT", payload);
      setSelectedCategories(categories);
      setNotice("تم تنزيل المنتجات المحددة فقط (" + chosen.length + ") إلى قائمة المراجعة. إجمالي القائمة الآن: " + saved.count + ". لم يتم اعتمادها أو نشرها.");
      await loadReview();
    } catch (err) { setError(err instanceof Error ? err.message : "تعذر تنزيل المنتجات إلى قائمة المراجعة."); }
    finally { setLoading(false); }
  }

  async function saveApprovedSelection() {
    const selectedRows = reviewProducts.filter(p => reviewSelectedIds.includes(p.id));
    if (!selectedRows.length) { setError("حدد المنتجات التي تريد حفظها في قائمة المنتجات المعتمدة."); return; }
    const chosen = selectCheapestReviewProducts(selectedRows);
    const duplicatesRemoved = selectedRows.length - chosen.length;
    const invalid = chosen.filter(p => !p.available || !p.name || !isValidCatalogSupplierPrice(Number(p.supplierPrice)) ||
      !["package", "amount", "specificpackage"].includes(p.productType.toLowerCase()));
    if (invalid.length) {
      setError("لا يمكن اعتماد المنتجات التالية قبل توفر سعر صالح ونوع خدمة مدعوم وحالة متاحة: " + invalid.slice(0, 8).map(p => p.name || p.id).join("، "));
      return;
    }
    setLoading(true); setError(""); setNotice("");
    try {
      const rows = chosen.map(p => ({
        id: p.id, providerProductId: p.id, name: p.name, nameAr: p.nameAr,
        category: p.category, imageUrl: p.imageUrl, supplierPrice: p.supplierPrice,
        basePrice: p.basePrice ?? null, currency: "TRY", customerPrice: Number(p.supplierPrice), profitPercent: 0,
        available: true, productType: p.productType, parentId: p.parentId,
        params: p.params, qtyValues: p.qtyValues
      }));
      const saved = await request("merge", "POST", { products: rows, selectedCategories });
      const remainingReview = reviewProducts.filter(p => !reviewSelectedIds.includes(p.id));
      try {
        const draftNow = await request("draft", "GET");
        const draftPayload = { ...draftNow.data, updatedAt: new Date().toISOString(), products: remainingReview.map(p => ({
          id: p.id, providerProductId: p.id, name: p.name, nameAr: p.nameAr,
          category: p.category, imageUrl: p.imageUrl, supplierPrice: p.supplierPrice,
          basePrice: p.basePrice ?? null, currency: p.currency, available: p.available,
          productType: p.productType, parentId: p.parentId, params: p.params, qtyValues: p.qtyValues
        })) };
        await request("draft", "PUT", draftPayload);
      } catch (queueError) {
        setError("تم حفظ المنتجات المعتمدة، لكن تعذر تحديث قائمة المراجعة لإزالة المنتجات التي اعتمدتها: " + (queueError instanceof Error ? queueError.message : "خطأ غير معروف"));
      }
      const approvedNow = await request("approved", "GET");
      setApprovedProducts(sortProducts(parseProducts(approvedNow.data)));
      setNotice("تمت فلترة " + selectedRows.length + " منتجاً عند الاعتماد، وإزالة " + duplicatesRemoved + " نسخة مكررة أغلى، وحفظ الأرخص فقط (" + chosen.length + "). الأقسام المختارة محفوظة للمزامنة التلقائية.");
      setView("approved");
      setReviewProducts(remainingReview);
      setReviewSelectedIds([]);
    } catch (err) { setError(err instanceof Error ? err.message : "تعذر حفظ المنتجات."); }
    finally { setLoading(false); }
  }

  async function saveSelectedCategoryScope() {
    setLoading(true); setError(""); setNotice("");
    try {
      const [currentApproved, currentDraft] = await Promise.all([request("approved", "GET"), request("draft", "GET")]);
      await request("approved", "PUT", { ...currentApproved.data, selectedCategories });
      const scopedDraftProducts = parseProducts(currentDraft.data).filter(product => selectedCategories.includes(product.category));
      await request("draft", "PUT", {
        ...currentDraft.data,
        selectedCategories,
        updatedAt: new Date().toISOString(),
        products: scopedDraftProducts.map(p => ({
          id: p.id, providerProductId: p.id, name: p.name, nameAr: p.nameAr,
          category: p.category, imageUrl: p.imageUrl, supplierPrice: p.supplierPrice,
          basePrice: p.basePrice ?? null, currency: p.currency, available: p.available,
          productType: p.productType, parentId: p.parentId, params: p.params, qtyValues: p.qtyValues
        }))
      });
      setNotice("تم حفظ نطاق المزامنة: " + selectedCategories.length.toLocaleString("ar") + " قسم. لم يتم تغيير الخدمات المنشورة.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر حفظ الأقسام المختارة.");
    } finally {
      setLoading(false);
    }
  }

  async function removeApprovedSelection(productIds: string[], categoryNames: string[]) {
    if (!productIds.length && !categoryNames.length) {
      setError("حدد خدمة واحدة أو قسماً واحداً على الأقل للإزالة.");
      return;
    }
    const description = [
      categoryNames.length ? "الأقسام: " + categoryNames.join("، ") : "",
      productIds.length ? "الخدمات المحددة: " + productIds.length : ""
    ].filter(Boolean).join("\n");
    const confirmed = window.confirm("سيتم إزالة العناصر التالية من كاتالوج AlayhamCell المعتمد والمنشور:\n" + description +
      "\nلن تتأثر الطلبات السابقة أو حسابات العملاء أو Firestore أو خدمات الموردين الآخرين. الأقسام المحذوفة ستُزال أيضاً من نطاق المزامنة، والخدمات المحذوفة لن يعيدها الاكتشاف التلقائي. هل تريد المتابعة؟");
    if (!confirmed) return;
    setLoading(true); setError(""); setNotice("");
    try {
      const result = await request("remove", "POST", { productIds, categories: categoryNames });
      const current = await request("approved", "GET");
      setApprovedProducts(sortProducts(parseProducts(current.data)));
      setSelectedCategories(Array.isArray(current.data?.selectedCategories) ? current.data.selectedCategories : []);
      setApprovedSelectedIds([]);
      setApprovedSelectedCategories([]);
      setNotice("تمت الإزالة بنجاح: " + Number(result.removedProducts || 0).toLocaleString("ar") +
        " خدمة، و" + Number(result.removedScopeCategories || 0).toLocaleString("ar") +
        " قسم من نطاق المزامنة. تم تحديث الكاتالوج المنشور فوراً.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذرت إزالة الخدمات المحددة.");
    } finally {
      setLoading(false);
    }
  }

  async function publishNow() {
    setLoading(true); setError(""); setNotice("");
    try {
      const result = await request("publish", "POST");
      setNotice("تم النشر الفوري بنجاح. عدد الخدمات المنشورة: " + Number(result.count).toLocaleString("ar") + ".");
    } catch (err) { setError(err instanceof Error ? err.message : "تعذر نشر المنتجات."); }
    finally { setLoading(false); }
  }

  async function resetApprovedCatalog() {
    const confirmed = window.confirm("سيتم حذف جميع خدمات AlayhamCell المعتمدة وإلغاء تحديد الأقسام المعتمدة وإفراغ كتالوجها المنشور. لن تتأثر الطلبات السابقة أو حسابات العملاء أو Firestore أو الخدمات الأخرى. هل تريد المتابعة؟");
    if (!confirmed) return;
    setLoading(true); setError(""); setNotice("");
    try {
      const result = await request("reset", "DELETE");
      setApprovedProducts([]);
      setSelectedCategories([]);
      setView("supplier");
      setNotice("تمت إزالة " + Number(result.removedProducts || 0).toLocaleString("ar") + " خدمة و" + Number(result.removedCategories || 0).toLocaleString("ar") + " قسماً معتمداً. أصبح كتالوج AlayhamCell المنشور فارغاً، ويمكنك جلب الكتالوج واختيار الأقسام من جديد.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذرت إزالة الخدمات والأقسام المعتمدة.");
    } finally {
      setLoading(false);
    }
  }
  function toggleSelection(id: string, checked: boolean, review = false) {
    const setter = review ? setReviewSelectedIds : setSelectedIds;
    setter(current => checked ? Array.from(new Set([...current, id])) : current.filter(value => value !== id));
    if (!review && checked) {
      const product = products.find(item => item.id === id);
      if (product) setSelectedCategories(current => Array.from(new Set([...current, product.category])));
    }
  }

  function toggleCategory(category: string, checked: boolean) {
    setSelectedCategories(current => checked ? Array.from(new Set([...current, category])) : current.filter(value => value !== category));
    if (!checked) setSelectedIds(current => current.filter(id => !products.some(product => product.id === id && product.category === category)));
  }

  return (
    <section className="page-card">
      <h3>كتالوج AlayhamCell</h3>
      <div className="page-card" aria-label="حساب المورد">
        <h4>حساب AlayhamCell</h4>
        <p>اسم الحساب: <b>{supplierAccount?.name || "—"}</b></p>
        <p>الرصيد: <b>{supplierAccount ? supplierAccount.balance + " " + supplierAccount.currency : "جارٍ جلب الرصيد..."}</b></p>
        <p className="muted">{supplierAccountError || "يتحدث الرصيد تلقائياً عند ورود إشعار من المورد."}</p>
      </div>
      <div className="service-actions">
        <button type="button" className="secondary" disabled={loading || !user} onClick={() => void resetApprovedCatalog()}>إزالة الخدمات والأقسام المعتمدة</button>
        <button type="button" disabled={loading || !user} onClick={() => void fetchSupplierCatalog()}>{loading ? "جارٍ الاتصال..." : "جلب كاتالوج المورد"}</button>
        <button type="button" className="secondary" disabled={loading || !user} onClick={() => void loadReview()}>قائمة المراجعة</button>
        <button type="button" className="secondary" disabled={loading || !user} onClick={() => void loadApproved()}>قائمة المنتجات المعتمدة</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}

      {view === "supplier" && products.length > 0 && <>
        <p className="muted">الأقسام: {categories.length} · المنتجات المطابقة: {visibleProducts.length.toLocaleString("ar")} من {products.length.toLocaleString("ar")} · المحدد: {selectedIds.length}</p>
        {categories.map(name => {
          const count = visibleProducts.filter(p => p.category === name).length;
          return <details className="page-card" key={name}>
            <summary><b>{name}</b><span className="muted"> — {count.toLocaleString("ar")} منتج</span></summary>
            <div className="service-actions">
              <label><input type="checkbox" checked={selectedCategories.includes(name)} onChange={e => toggleCategory(name, e.target.checked)} /> مراقبة هذا القسم وإضافة خدماته الجديدة تلقائياً</label>
              <button type="button" className="secondary small" onClick={() => { setSelectedCategories(current => Array.from(new Set([...current, name]))); setSelectedIds(current => Array.from(new Set([...current, ...products.filter(p => p.category === name && hasPrice(p.raw)).map(p => p.id)]))); }}>تحديد كل منتجات القسم</button>
              <button type="button" className="secondary small" onClick={() => toggleCategory(name, false)}>إلغاء تحديد القسم</button>
            </div>
            {(() => {
              const rows = sortProducts(visibleProducts.filter(p => p.category === name));
              const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
              const currentPage = Math.min(pageByCategory[name] || 1, pages);
              const visible = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
              return <>
                <div className="table-wrap"><table><thead><tr><th>اختيار</th><th>معرّف الخدمة لدى المورد</th><th>اسم المنتج</th><th>السعر</th><th>التفاصيل الخام من المورد</th></tr></thead>
                  <tbody>{visible.map((p, i) => <tr key={p.id + "-" + i}>
                    <td><input type="checkbox" checked={selectedIds.includes(p.id)} disabled={!hasPrice(p.raw) || p.id.startsWith("missing-")} onChange={e => toggleSelection(p.id, e.target.checked)} aria-label={"اختيار " + p.name} /></td>
                    <td><b dir="ltr">{p.id}</b></td><td>{p.name}</td><td>{String(p.supplierPrice ?? "—")} TRY</td>
                    <td><details><summary>عرض جميع الحقول</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", direction: "ltr", textAlign: "left", maxHeight: 420, overflow: "auto" }}>{JSON.stringify(p.raw, null, 2)}</pre></details></td>
                  </tr>)}</tbody></table></div>
                <div className="service-actions">
                  <button type="button" className="secondary small" disabled={currentPage <= 1} onClick={() => setPageByCategory(current => ({ ...current, [name]: Math.max(1, currentPage - 1) }))}>السابقة</button>
                  {Array.from({ length: pages }, (_, index) => index + 1).map(pageNumber =>
                    <button type="button" className={pageNumber === currentPage ? "small" : "secondary small"} key={pageNumber} aria-current={pageNumber === currentPage ? "page" : undefined} onClick={() => setPageByCategory(current => ({ ...current, [name]: pageNumber }))}>{pageNumber}</button>
                  )}
                  <span className="muted">{visible.length} من {rows.length} منتج</span>
                  <button type="button" className="secondary small" disabled={currentPage >= pages} onClick={() => setPageByCategory(current => ({ ...current, [name]: Math.min(pages, currentPage + 1) }))}>التالية</button>
                </div>
              </>;
            })()}
          </details>;
        })}
        <p className="muted">الأقسام المحددة للمزامنة التلقائية: {selectedCategories.length}</p>
        <div className="service-actions">
          <button type="button" className="secondary" disabled={loading} onClick={() => void saveSelectedCategoryScope()}>حفظ نطاق الأقسام للمزامنة</button>
          <button type="button" disabled={loading || selectedIds.length === 0} onClick={() => void downloadSelectedToReview()}>تنزيل المحدد إلى قائمة المراجعة ({selectedIds.length})</button>
        </div>
      </>}

      {view === "review" && <>
        <h4>قائمة المراجعة</h4>
        <p className="muted">تظهر هنا المنتجات التي اخترتها فقط، وتبقى النسخ المتشابهة ظاهرة للمراجعة. عند الاعتماد تُقارن الخدمات المتطابقة بالاسم والكمية ومواصفات التنفيذ ويُحتفظ بأرخص سعر. الأقسام المحددة هي وحدها التي تدخل في المزامنة التلقائية.</p>
        <p>منتجات المراجعة: {visibleReviewProducts.length} من {reviewProducts.length} · المحدد: {reviewSelectedIds.filter(id => visibleReviewProducts.some(p => p.id === id)).length}</p>
        <div className="service-actions"><button type="button" className="secondary small" onClick={() => setReviewSelectedIds(reviewProducts.map(p => p.id))}>تحديد الكل</button><button type="button" className="secondary small" onClick={() => setReviewSelectedIds([])}>إلغاء تحديد الكل</button></div>
        <div className="table-wrap"><table><thead><tr><th>اختيار</th><th>المنتج</th><th>السعر المباشر لدى المورد</th><th>التوفر</th></tr></thead><tbody>
          {visibleReviewProducts.slice((reviewPage - 1) * PAGE_SIZE, reviewPage * PAGE_SIZE).map(p => <tr key={p.id}><td><input type="checkbox" checked={reviewSelectedIds.includes(p.id)} onChange={e => toggleSelection(p.id, e.target.checked, true)} /></td><td>{p.name}<div className="muted">{p.category} · {p.id}</div></td><td>{String(p.supplierPrice)} TRY</td><td>{p.available ? "متاح" : "غير متاح"}</td></tr>)}
        </tbody></table></div>
        {visibleReviewProducts.length > PAGE_SIZE && <div className="service-actions">
          <button type="button" className="secondary small" disabled={reviewPage <= 1} onClick={() => setReviewPage(v => Math.max(1, v - 1))}>السابقة</button>
          {Array.from({ length: Math.ceil(visibleReviewProducts.length / PAGE_SIZE) }, (_, index) => index + 1).map(pageNumber =>
            <button type="button" className={pageNumber === reviewPage ? "small" : "secondary small"} key={pageNumber} aria-current={pageNumber === reviewPage ? "page" : undefined} onClick={() => setReviewPage(pageNumber)}>{pageNumber}</button>
          )}
          <button type="button" className="secondary small" disabled={reviewPage >= Math.ceil(visibleReviewProducts.length / PAGE_SIZE)} onClick={() => setReviewPage(v => Math.min(Math.ceil(visibleReviewProducts.length / PAGE_SIZE), v + 1))}>التالية</button>
        </div>}
        <button type="button" disabled={loading || reviewSelectedIds.length === 0} onClick={() => void saveApprovedSelection()}>حفظ في قائمة المنتجات المعتمدة ({reviewSelectedIds.length})</button>
      </>}

      {view === "approved" && <>
        <h4>قائمة المنتجات المعتمدة</h4>
        <p>المنتجات المطابقة: {visibleApprovedProducts.length} من {approvedProducts.length} · الخدمات المحددة: {approvedSelectedIds.length} · الأقسام المحددة: {approvedSelectedCategories.length}</p>
        <div className="service-actions">
          <button type="button" className="secondary small" disabled={loading || !visibleApprovedProducts.length} onClick={() => setApprovedSelectedIds(Array.from(new Set([...approvedSelectedIds, ...visibleApprovedProducts.map(p => p.id)])))}>تحديد الخدمات الظاهرة</button>
          <button type="button" className="secondary small" disabled={loading} onClick={() => { setApprovedSelectedIds([]); setApprovedSelectedCategories([]); }}>إلغاء كل التحديد</button>
          <button type="button" className="secondary small" disabled={loading || (!approvedSelectedIds.length && !approvedSelectedCategories.length)} onClick={() => void removeApprovedSelection(approvedSelectedIds, approvedSelectedCategories)}>إزالة المحدد من الكاتالوج ({approvedSelectedIds.length + approvedSelectedCategories.length})</button>
        </div>
        {Array.from(new Set(visibleApprovedProducts.map(p => p.category))).sort((a, b) => a.localeCompare(b, "ar")).map(category => {
          const rows = visibleApprovedProducts.filter(p => p.category === category);
          const categoryIds = rows.map(p => p.id);
          const categorySelected = approvedSelectedCategories.includes(category);
          const expanded = expandedApprovedCategories.includes(category);
          return <details className="page-card" key={category} open={expanded} onToggle={event => {
            const isOpen = (event.currentTarget as HTMLDetailsElement).open;
            setExpandedApprovedCategories(current => isOpen
              ? Array.from(new Set([...current, category]))
              : current.filter(value => value !== category));
          }}>
            <summary><b>{category}</b><span className="muted"> — {rows.length.toLocaleString("ar")} خدمة معتمدة</span></summary>
            <div className="service-actions">
              <label><input type="checkbox" checked={categorySelected} onChange={e => setApprovedSelectedCategories(current => e.target.checked
                ? Array.from(new Set([...current, category]))
                : current.filter(value => value !== category))} /> تحديد القسم بالكامل للإزالة</label>
              <button type="button" className="secondary small" disabled={loading} onClick={() => setApprovedSelectedIds(current =>
                current.some(id => categoryIds.includes(id))
                  ? current.filter(id => !categoryIds.includes(id))
                  : Array.from(new Set([...current, ...categoryIds]))
              )}>تحديد / إلغاء تحديد خدمات القسم</button>
              <button type="button" className="secondary small" disabled={loading} onClick={() => void removeApprovedSelection([], [category])}>إزالة القسم بالكامل</button>
            </div>
            <div className="table-wrap"><table><thead><tr><th>اختيار</th><th>المنتج</th><th>سعر المورد</th><th>سعر العميل</th><th>إجراء</th></tr></thead><tbody>
              {rows.map(p => <tr key={p.id}>
                <td><input type="checkbox" checked={approvedSelectedIds.includes(p.id)} onChange={e => setApprovedSelectedIds(current =>
                  e.target.checked ? Array.from(new Set([...current, p.id])) : current.filter(id => id !== p.id)
                )} aria-label={"تحديد " + p.name + " للإزالة"} /></td>
                <td>{p.name}<div className="muted">{p.id}</div></td>
                <td>{String(p.supplierPrice)} TRY</td>
                <td>يُدار من إعدادات قائمة الاعتماد</td>
                <td><button type="button" className="secondary small" disabled={loading} onClick={() => void removeApprovedSelection([p.id], [])}>إزالة الخدمة</button></td>
              </tr>)}
            </tbody></table></div>
          </details>;
        })}
        {visibleApprovedProducts.length === 0 && <p className="muted">لا توجد خدمات مطابقة ضمن القائمة المعتمدة.</p>}
        <button type="button" disabled={loading || approvedProducts.length === 0} onClick={() => void publishNow()}>نشر فوري</button>
      </>}
      {!loading && view === "supplier" && products.length === 0 && <p className="muted">اضغط «جلب كاتالوج المورد» لعرض أقسام ومنتجات المورد.</p>}
    </section>
  );
}
