import { useMemo, useState } from "react";

type SupplierProduct = Record<string, unknown>;

function categoryName(product: SupplierProduct): string {
  const value = product.category_name ?? product.categor_name ?? product.category;
  if (value == null || value === "") return "بدون قسم";
  if (typeof value === "string" || typeof value === "number") return String(value);
  return JSON.stringify(value) ?? String(value);
}

function prettyRaw(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? String(value);
}

export default function ApprovedAlayhamCatalog({ user }: { user: { uid: string; getIdToken: (forceRefresh?: boolean) => Promise<string> } | null }) {
  const [products, setProducts] = useState<SupplierProduct[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const categories = useMemo(() => {
    const grouped = new Map<string, SupplierProduct[]>();
    for (const product of products) {
      const name = categoryName(product);
      const rows = grouped.get(name) || [];
      rows.push(product);
      grouped.set(name, rows);
    }
    return Array.from(grouped, ([name, items]) => ({ name, items }));
  }, [products]);

  async function fetchSupplierCatalog() {
    if (!user) {
      setError("سجّل الدخول بحساب المدير أولاً.");
      return;
    }
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/alayhamcell/products", {
        method: "GET",
        headers: { Authorization: "Bearer " + idToken, Accept: "application/json" },
        cache: "no-store"
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true || !Array.isArray(result?.data)) {
        throw new Error(result?.error || "تعذر جلب كتالوج المورد.");
      }
      setProducts(result.data);
      setNotice("تم جلب " + result.data.length.toLocaleString("ar") + " منتج خام من AlayhamCell. البيانات معروضة كما وصلت من المورد دون تعديل أو حفظ.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر الاتصال بمورد AlayhamCell.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="page-card">
      <h3>كتالوج AlayhamCell</h3>
      <div className="service-actions">
        <button type="button" disabled={loading || !user} onClick={() => void fetchSupplierCatalog()}>
          {loading ? "جارٍ الاتصال بالمورد..." : "جلب كاتالوج المورد"}
        </button>
      </div>
      {notice && <p className="notice" role="status">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {products.length > 0 && (
        <div>
          <p className="muted">عدد الأقسام: {categories.length.toLocaleString("ar")} · إجمالي المنتجات: {products.length.toLocaleString("ar")}</p>
          {categories.map((category, index) => (
            <details className="page-card" key={category.name + "-" + index}>
              <summary>
                <b>{category.name}</b>
                <span className="muted"> — {category.items.length.toLocaleString("ar")} منتج</span>
              </summary>
              <div>
                {category.items.map((product, productIndex) => {
                  const title = String(product.name ?? product.title ?? product.product_name ?? product.id ?? ("منتج " + (productIndex + 1)));
                  return (
                    <details className="page-card" key={String(product.id ?? product.providerProductId ?? "product") + "-" + productIndex}>
                      <summary>{title}</summary>
                      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", direction: "ltr", textAlign: "left", maxHeight: "480px", overflow: "auto" }}>
                        {prettyRaw(product)}
                      </pre>
                    </details>
                  );
                })}
              </div>
            </details>
          ))}
        </div>
      )}
      {!loading && products.length === 0 && !error && (
        <p className="muted">اضغط «جلب كاتالوج المورد» لعرض أقسام ومنتجات المورد الخام هنا.</p>
      )}
    </section>
  );
}
