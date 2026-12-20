import { useEffect, useMemo, useState } from "react";

type CatalogUser = { uid: string; getIdToken: (forceRefresh?: boolean) => Promise<string> };
type Props = { user: CatalogUser | null };
type CatalogPayload = { schemaVersion: number; provider: string; updatedAt?: string; pricing?: any; products: Array<Record<string, any>> };

const API = "https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell";

function effectiveCategory(product: Record<string, any>) {
  return String(product.storeCategory ?? product.category ?? "غير مصنف").trim() || "غير مصنف";
}

export default function StoreCategoryManagement({ user }: Props) {
  const [payload, setPayload] = useState<CatalogPayload | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const [editing, setEditing] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const categories = useMemo(() => {
    if (!payload) return [];
    const counts = new Map<string, number>();
    for (const product of payload.products) {
      const category = effectiveCategory(product);
      counts.set(category, (counts.get(category) || 0) + 1);
    }
    return Array.from(counts.entries()).map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name, "ar"));
  }, [payload]);

  async function request(kind: "GET" | "PUT", body?: CatalogPayload) {
    if (!user) throw new Error("سجّل الدخول بحساب المدير أولاً.");
    const token = await user.getIdToken();
    const response = await fetch(API + "/approved", {
      method: kind,
      headers: { Authorization: "Bearer " + token, Accept: "application/json", ...(kind === "PUT" ? { "Content-Type": "application/json" } : {}) },
      ...(kind === "PUT" ? { body: JSON.stringify(body) } : {}),
      cache: "no-store"
    });
    const result = await response.json();
    if (!response.ok || result?.ok !== true) throw new Error(result?.error || "تعذر الوصول إلى ملف الأقسام المعتمد.");
    return result;
  }

  async function publish() {
    if (!user) throw new Error("سجّل الدخول بحساب المدير أولاً.");
    const token = await user.getIdToken();
    const response = await fetch(API + "/publish", {
      method: "POST", headers: { Authorization: "Bearer " + token, Accept: "application/json" }, cache: "no-store"
    });
    const result = await response.json();
    if (!response.ok || result?.ok !== true || result?.published !== true) {
      throw new Error(result?.error || "تم حفظ الأقسام لكن تعذر تأكيد نشرها للعملاء.");
    }
    return result;
  }

  async function load() {
    setLoading(true); setError(""); setNotice("");
    try {
      const result = await request("GET");
      const next = result.data as CatalogPayload;
      if (!next || !Array.isArray(next.products)) throw new Error("ملف الكتالوج المعتمد غير صالح.");
      setPayload(next);
      setSelected([]);
      setTarget("");
      setNotice("تم تحميل " + next.products.length.toLocaleString("ar") + " منتجاً معتمداً. لم تتم قراءة أو كتابة Firestore.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تحميل الأقسام."); }
    finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, [user?.uid]);

  async function clearAllStoreCatalog() {
    if (!user || !payload) return;
    setLoading(true); setError(""); setNotice("");
    let saved = false;
    try {
      // Read the latest approved file before showing the destructive confirmation.
      const freshResult = await request("GET");
      const fresh = freshResult.data as CatalogPayload;
      if (!fresh || !Array.isArray(fresh.products)) throw new Error("تعذر قراءة أحدث نسخة من الكتالوج.");
      const productCount = fresh.products.length;
      const categoryCount = new Set(fresh.products.map(effectiveCategory)).size;
      if (!productCount) {
        setPayload(fresh);
        setSelected([]);
        setNotice("الكتالوج فارغ بالفعل؛ لا توجد خدمات أو أقسام لحذفها.");
        return;
      }
      const confirmed = window.confirm(
        "تحذير: حذف كامل كتالوج المتجر؟\n\n" +
        "الخدمات التي سيتم حذفها: " + productCount.toLocaleString("ar") + "\n" +
        "الأقسام التي ستختفي معها: " + categoryCount.toLocaleString("ar") + "\n\n" +
        "سيُفرغ ملف الخدمات المعتمد وتُزال الخدمات والأقسام من واجهة العملاء. " +
        "لن تُحذف قائمة المورد للمراجعة، ولن تتغير الطلبات السابقة أو المحافظ أو الأرصدة أو الإيداعات أو حسابات العملاء. " +
        "لن تتم قراءة أو كتابة Firestore.\n\nهل تريد المتابعة؟"
      );
      if (!confirmed) return;
      const emptyPayload: CatalogPayload = {
        ...fresh,
        updatedAt: new Date().toISOString(),
        products: []
      };
      // Reuse the existing approved-file PUT and publish flows; no parallel endpoint.
      await request("PUT", emptyPayload);
      saved = true;
      await publish();
      setPayload(emptyPayload);
      setSelected([]);
      setTarget("");
      setEditing("");
      setRenameValue("");
      setNotice("تم حذف جميع الخدمات (" + productCount.toLocaleString("ar") +
        ") والأقسام التابعة لها (" + categoryCount.toLocaleString("ar") +
        ") من كتالوج المتجر ونشر القائمة الفارغة. قائمة المورد للمراجعة محفوظة، والطلبات والحسابات والأرصدة كما هي، ولم يتم استخدام Firestore.");
    } catch (e) {
      const message = e instanceof Error ? e.message : "حدث خطأ غير متوقع.";
      setError(saved
        ? "تم تفريغ ملف الخدمات المعتمد وتحديث النسخة المنشورة، لكن تعذر تأكيد خطوة النشر: " + message
        : message);
    } finally { setLoading(false); }
  }

  async function saveCategoryChanges(transform: (products: Array<Record<string, any>>) => Array<Record<string, any>>, success: string) {
    if (!payload || !user) return;
    setLoading(true); setError(""); setNotice("");
    let saved = false;
    try {
      const freshResult = await request("GET");
      const fresh = freshResult.data as CatalogPayload;
      if (!fresh || !Array.isArray(fresh.products)) throw new Error("تعذر قراءة أحدث نسخة من الكتالوج.");
      const nextPayload: CatalogPayload = {
        ...fresh,
        updatedAt: new Date().toISOString(),
        products: transform(fresh.products)
      };
      await request("PUT", nextPayload);
      saved = true;
      await publish();
      setPayload(nextPayload);
      setSelected([]);
      setEditing("");
      setRenameValue("");
      setTarget("");
      setNotice(success + " تم نشر التغيير للعملاء. بقيت الطلبات السابقة وحسابات العملاء والأرصدة كما هي، ولم تتم قراءة أو كتابة Firestore.");
    } catch (e) {
      const message = e instanceof Error ? e.message : "حدث خطأ غير متوقع.";
      setError(saved ? "تم حفظ التعديل في ملف الاعتماد، لكن تعذر تأكيد النشر: " + message : message);
    } finally { setLoading(false); }
  }

  function beginRename(category: string) {
    setEditing(category); setRenameValue(category); setError(""); setNotice("");
  }

  async function renameCategory() {
    const source = editing, name = renameValue.trim();
    if (!source || !name || name.length > 120) { setError("اكتب اسماً صالحاً للقسم (حتى 120 حرفاً)."); return; }
    if (name === source) { setEditing(""); return; }
    if (categories.some(item => item.name === name)) { setError("يوجد قسم بهذا الاسم بالفعل."); return; }
    await saveCategoryChanges(products => products.map(product =>
      effectiveCategory(product) === source ? { ...product, storeCategory: name } : product
    ), "تم تعديل اسم القسم «" + source + "» إلى «" + name + "».");
  }

  async function moveCategories(sources: string[], destination: string, action: "move" | "delete") {
    const validSources = sources.filter(value => value && value !== destination);
    if (!validSources.length || !destination) { setError("حدد قسماً واحداً على الأقل ووجهة مختلفة."); return; }
    const affected = payload?.products.filter(product => validSources.includes(effectiveCategory(product))).length || 0;
    if (!affected) { setError("لا توجد منتجات ضمن الأقسام المحددة."); return; }
    const title = action === "delete" ? "حذف الأقسام المحددة" : "نقل الأقسام المحددة";
    if (!window.confirm(title + "؟ سيتم نقل " + affected + " منتجاً إلى «" + destination + "». لن تُحذف المنتجات أو الطلبات السابقة أو بيانات العملاء.")) return;
    await saveCategoryChanges(products => products.map(product =>
      validSources.includes(effectiveCategory(product)) ? { ...product, storeCategory: destination } : product
    ), action === "delete"
      ? "تم حذف " + validSources.length + " قسماً بعد نقل منتجاتها إلى «" + destination + "»."
      : "تم نقل " + validSources.length + " قسماً إلى «" + destination + "».");
  }

  return <>
    <h3>إدارة أقسام المتجر</h3>
    <section className="page-card">
      <p className="muted">تُدار الأقسام من ملف الكتالوج المعتمد على الخادم. تعديل الاسم أو نقل/حذف القسم يحدّث تصنيف المنتجات وينشره للعملاء مباشرة. زر الحذف الكامل يزيل جميع الخدمات والأقسام التابعة لها فقط، مع إبقاء قائمة المورد للمراجعة والطلبات والحسابات والأرصدة دون تغيير. لا يُستخدم Firestore.</p>
      <div className="service-actions">
        <button type="button" className="secondary" disabled={loading || !user} onClick={() => void load()}>{loading ? "جارٍ التحميل..." : "تحديث قائمة الأقسام"}</button>
        <button type="button" className="secondary danger-button" disabled={loading || !user || !payload?.products.length} onClick={() => void clearAllStoreCatalog()}>حذف جميع خدمات المتجر وأقسامها</button>
        <button type="button" className="secondary small" disabled={!categories.length || loading} onClick={() => setSelected(categories.map(item => item.name))}>تحديد الكل</button>
        <button type="button" className="secondary small" disabled={!selected.length || loading} onClick={() => setSelected([])}>إلغاء التحديد</button>
      </div>
      {payload && <p className="muted">عدد الأقسام: {categories.length} · المنتجات المعتمدة: {payload.products.length.toLocaleString("ar")} · الأقسام المحددة: {selected.length}</p>}
      <div className="admin-modal-service-list">
        {categories.map(item => <div className="admin-modal-service-item" key={item.name}>
          <input type="checkbox" aria-label={"تحديد القسم " + item.name} checked={selected.includes(item.name)} disabled={loading}
            onChange={event => setSelected(current => event.target.checked ? Array.from(new Set([...current, item.name])) : current.filter(value => value !== item.name))} />
          <span><b>{item.name}</b><small>{item.count.toLocaleString("ar")} منتج</small></span>
          <button type="button" className="secondary small" disabled={loading} onClick={() => beginRename(item.name)}>تعديل الاسم</button>
          <button type="button" className="secondary small" disabled={loading || categories.length < 2} onClick={() => { setSelected([item.name]); setTarget(categories.find(value => value.name !== item.name)?.name || ""); }}>نقل</button>
          <button type="button" className="secondary small danger-button" disabled={loading || categories.length < 2} onClick={() => void moveCategories([item.name], target && target !== item.name ? target : categories.find(value => value.name !== item.name)?.name || "", "delete")}>حذف</button>
        </div>)}
      </div>
      {!categories.length && <p className="muted">لا توجد أقسام في الكتالوج المعتمد. حمّل الملف أو تحقق من حالة النشر.</p>}
      {editing && <section className="page-card">
        <h4>تعديل اسم القسم</h4>
        <label>الاسم الجديد<input value={renameValue} onChange={event => setRenameValue(event.target.value)} maxLength={120} /></label>
        <div className="service-actions">
          <button type="button" disabled={loading || !renameValue.trim()} onClick={() => void renameCategory()}>حفظ الاسم ونشره</button>
          <button type="button" className="secondary" disabled={loading} onClick={() => setEditing("")}>إلغاء</button>
        </div>
      </section>}
      <section className="page-card">
        <h4>نقل أو حذف الأقسام المحددة</h4>
        <label>القسم الوجهة<select value={target} onChange={event => setTarget(event.target.value)}>
          <option value="">اختر القسم الوجهة</option>
          {categories.filter(item => !selected.includes(item.name)).map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select></label>
        <div className="service-actions">
          <button type="button" disabled={loading || !selected.length || !target} onClick={() => void moveCategories(selected, target, "move")}>نقل المحدد</button>
          <button type="button" className="secondary danger-button" disabled={loading || !selected.length || !target} onClick={() => void moveCategories(selected, target, "delete")}>حذف المحدد ونقل منتجاته</button>
        </div>
      </section>
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}
    </section>
  </>;
}
