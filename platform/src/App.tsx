import { useEffect, useState } from "react";
import { createUserWithEmailAndPassword, onAuthStateChanged, signInWithEmailAndPassword, signOut, type User } from "firebase/auth";
import { auth, db } from "./firebase";
import { doc, setDoc, serverTimestamp } from "firebase/firestore";

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  useEffect(() => onAuthStateChanged(auth, current => { setUser(current); setAuthReady(true); }), []);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"login" | "register">("register");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      if (mode === "register") {
        const credential = await createUserWithEmailAndPassword(auth, email, password);
        await setDoc(doc(db, "users", credential.user.uid), {
          uid: credential.user.uid,
          email: credential.user.email ?? email,
          displayName: "",
          role: "customer",
          createdAt: serverTimestamp()
        });
      }
      else await signInWithEmailAndPassword(auth, email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر إتمام العملية");
    } finally { setBusy(false); }
  }

  if (!authReady) return <main className="shell"><p>جارٍ تحميل المنصة...</p></main>;
  return <main className="shell">
    <header><div className="mark">I</div><div><h1>İbnalarabstore</h1><p>منصة الشحن والخدمات الرقمية</p></div></header>
    {user ? <section className="panel">
      <span className="eyebrow">الحساب</span><h2>أهلاً بك في منصتك</h2>
      <p className="muted">{user.email}</p>
      <p>تم تسجيل الدخول. ستظهر هنا لوحة الخدمات والمحفظة والطلبات بعد استكمال إعدادات الإدارة.</p>
      <button className="secondary" onClick={() => signOut(auth)}>تسجيل الخروج</button>
    </section> : <section className="panel">
      <span className="eyebrow">ابدأ الآن</span><h2>{mode === "register" ? "إنشاء حساب جديد" : "تسجيل الدخول"}</h2>
      <p className="muted">أنشئ حسابك للوصول إلى خدمات المنصة.</p>
      <form onSubmit={submit}>
        <label>البريد الإلكتروني<input type="email" value={email} onChange={e => setEmail(e.target.value)} required /></label>
        <label>كلمة المرور<input type="password" minLength={6} value={password} onChange={e => setPassword(e.target.value)} required /></label>
        {error && <p className="error">{error}</p>}
        <button disabled={busy}>{busy ? "يرجى الانتظار..." : mode === "register" ? "إنشاء الحساب" : "دخول"}</button>
      </form>
      <button className="link" onClick={() => {setMode(mode === "register" ? "login" : "register");setError("");}}>
        {mode === "register" ? "لديك حساب؟ سجّل الدخول" : "ليس لديك حساب؟ أنشئ حساباً"}
      </button>
    </section>}
    <footer>© İbnalarabstore · نسخة تأسيسية قيد الإعداد</footer>
  </main>;
}