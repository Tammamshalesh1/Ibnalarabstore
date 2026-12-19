"use strict";

const express = require("express");
const { timingSafeEqual } = require("node:crypto");
const { fetchAlayhamRawJson } = require("./alayham-raw-catalog.cjs");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

// Log only request metadata; never log authorization headers, API tokens, or bodies.
app.use((req, res, next) => {
  const startedAt = Date.now();
  res.on("finish", () => console.log(JSON.stringify({
    event: "http_request",
    method: req.method,
    path: req.path,
    status: res.statusCode,
    durationMs: Date.now() - startedAt
  })));
  next();
});

function authorized(req) {
  const expected = process.env.RAW_CATALOG_ACCESS_TOKEN || "";
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

app.get("/healthz", (_req, res) => res.status(200).json({ ok: true, mode: "read-only-supplier-export" }));

// A same-origin download page: the access token is entered locally and sent only
// as an Authorization header to this service. It is never placed in the URL.
app.get("/download", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.type("html").send(`<!doctype html>
<html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>تنزيل بيانات المورد الخام</title>
<style>
body{font-family:system-ui,sans-serif;max-width:560px;margin:32px auto;padding:0 18px;line-height:1.7;color:#17202a}
input,button{box-sizing:border-box;width:100%;padding:14px;margin:8px 0;border-radius:10px;font-size:16px}
input{border:1px solid #aaa}button{border:0;background:#175c9e;color:white;font-weight:700}
button:disabled{opacity:.55}#status{white-space:pre-wrap;margin-top:14px}
</style>
<h2>تنزيل بيانات AlayhamCell الخام</h2>
<p>أدخل مفتاح الوصول الخاص بخدمة الاختبار. المفتاح يُرسل إلى هذه الخدمة فقط، ولا يُحفظ في الصفحة أو في الرابط.</p>
<input id="token" type="password" autocomplete="off" placeholder="مفتاح الوصول">
<button id="products">تنزيل ملف المنتجات الخام</button>
<button id="profile">تنزيل ملف بيانات الحساب الخام</button>
<p id="status" role="status">جاهز للتنزيل. نزّل الملفين كل واحد على حدة.</p>
<script>
const token=document.getElementById('token');
const status=document.getElementById('status');
async function download(path,name,button){
  const value=token.value.trim();
  if(!value){status.textContent='أدخل مفتاح الوصول أولاً.';return;}
  button.disabled=true;status.textContent='جارٍ جلب الملف...';
  try{
    const response=await fetch(path,{method:'GET',headers:{Authorization:'Bearer '+value},cache:'no-store'});
    if(!response.ok){
      let message='فشل الطلب: HTTP '+response.status;
      try{
        const data=await response.json();
        if(data.error)message=data.error;
        const details=[
          data.supplierStatus?'حالة المورد: '+data.supplierStatus:'',
          data.supplierContentType?'نوع الرد: '+data.supplierContentType:'',
          data.wwwAuthenticate?'تحدي المصادقة: '+data.wwwAuthenticate:'',
          data.requestId?'رقم تتبع المورد: '+data.requestId:'',
          data.supplierBodyHint?'تفصيل الرد: '+data.supplierBodyHint:''
        ].filter(Boolean);
        if(details.length)message+='\\n'+details.join('\\n');
      }catch{}
      throw new Error(message);
    }
    const blob=await response.blob();
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');a.href=url;a.download=name;
    document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
    status.textContent='تم تجهيز '+name+' للتنزيل. إذا طلب Chrome الإذن، اختر تنزيل.';
  }catch(error){status.textContent='تعذّر التنزيل: '+error.message;}
  finally{button.disabled=false;}
}
document.getElementById('products').addEventListener('click',e=>download('/catalog','alayhamcell-original-products.json',e.currentTarget));
document.getElementById('profile').addEventListener('click',e=>download('/profile','alayhamcell-original-profile.json',e.currentTarget));
</script></html>`);
});

app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!authorized(req)) return res.status(401).json({ ok: false, error: "Unauthorized." });
  if (req.method !== "GET") return res.status(405).json({ ok: false, error: "Only GET is allowed." });
  next();
});

async function sendRaw(endpoint, filename, res) {
  if (!process.env.ALAYHAMCELL_API_TOKEN) {
    return res.status(503).json({ ok: false, error: "Supplier API token must be configured privately in this test service." });
  }
  try {
    const result = await fetchAlayhamRawJson({
      endpoint,
      apiToken: process.env.ALAYHAMCELL_API_TOKEN
    });
    res.setHeader("Content-Disposition", 'attachment; filename="' + filename + '"');
    res.type(result.contentType);
    return res.status(200).send(result.rawText);
  } catch (err) {
    console.error(JSON.stringify({
      event: "supplier_upstream_error",
      endpoint,
      supplierStatus: err.supplierStatus || null,
      requestId: err.requestId || null,
      contentType: err.supplierContentType || null,
      wwwAuthenticate: err.wwwAuthenticate || null,
      bodyHint: err.supplierBodyHint || null
    }));
    return res.status(err.statusCode || 502).json({
      ok: false,
      error: err.message || "Supplier request failed.",
      supplierStatus: err.supplierStatus || null,
      requestId: err.requestId || null,
      supplierContentType: err.supplierContentType || null,
      wwwAuthenticate: err.wwwAuthenticate || null,
      supplierBodyHint: err.supplierBodyHint || null
    });
  }
}

app.get("/catalog", (_req, res) => sendRaw("/client/api/products", "alayhamcell-original-products.json", res));
app.get("/profile", (_req, res) => sendRaw("/client/api/profile", "alayhamcell-original-profile.json", res));

const port = Number(process.env.PORT || 10000);
app.listen(port, "0.0.0.0", () => console.log("AlayhamCell raw read-only test service listening."));
