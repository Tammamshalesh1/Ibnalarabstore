"use strict";

const express = require("express");
const { timingSafeEqual, randomUUID } = require("node:crypto");
const { fetchAlayhamRawJson } = require("./alayham-raw-catalog.cjs");
const { compareCatalog } = require("./alayham-catalog-audit.cjs");
const approvedCatalog = require("./data/approved-catalog-snapshot.json");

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

app.get("/raw-notebook", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.type("html").send(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>دفتر كتالوج AlayhamCell الخام</title>
<style>
*{box-sizing:border-box}body{font:16px/1.7 system-ui,sans-serif;max-width:1100px;margin:24px auto;padding:0 14px;color:#17202a}
input,button{width:100%;padding:13px;margin:8px 0;border-radius:10px;font-size:16px}input{border:1px solid #aaa}
button{border:0;background:#175c9e;color:white;font-weight:700}button:disabled{opacity:.5}
#status{white-space:pre-wrap;background:#f1f4f8;border-radius:9px;padding:12px}
#raw{display:none;direction:ltr;text-align:left;white-space:pre;overflow:auto;max-height:65vh;background:#101820;color:#e7edf4;padding:14px;border-radius:10px;font:13px/1.5 ui-monospace,monospace;tab-size:2}
.note{color:#536273}
</style>
<h2>دفتر كتالوج AlayhamCell الخام</h2>
<p>هذه الصفحة تجلب رد المنتجات من المورد مباشرة. لا توجد أعمدة أو مصفوفات مفروضة، ولا اختيار حقول، ولا ترجمة، ولا ترتيب أو فلترة، ولا إعادة إنشاء JSON. نعرض النص الأصلي كما وصل وننزّله كما هو.</p>
<label for="token">مفتاح الوصول لخدمة الاختبار</label>
<input id="token" type="password" autocomplete="off" placeholder="أدخل مفتاح الوصول">
<button id="fetch">اجلب الكتالوج الخام وافتحه في الدفتر</button>
<button id="save" disabled>نزّل نفس النص الخام كملف JSON</button>
<p id="status" role="status">جاهز. لن يتم تنفيذ شراء أو فحص check أو تعديل على المتجر.</p>
<pre id="raw"></pre>
<p class="note">المعروض داخل الدفتر هو نص استجابة المورد حرفياً، وليس تقريراً محللاً. تنزيل الملف يحفظ نفس الاستجابة، بما فيها أسماء الحقول والقيم والترتيب والمسافات والأرقام العشرية.</p>
<script src="/raw-notebook.js" defer></script></html>`);
});

app.get("/raw-notebook.js", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; connect-src 'self'; base-uri 'none'");
  res.type("application/javascript").send(String.raw`"use strict";
(() => {
  const token = document.getElementById("token");
  const status = document.getElementById("status");
  const raw = document.getElementById("raw");
  const fetchButton = document.getElementById("fetch");
  const saveButton = document.getElementById("save");
  let originalText = null;

  if (!token || !status || !raw || !fetchButton || !saveButton) return;
  status.textContent = "جاهز. أدخل مفتاح الوصول ثم اضغط زر الجلب.";

  fetchButton.addEventListener("click", async () => {
    const access = token.value.trim();
    if (!access) {
      status.textContent = "أدخل مفتاح الوصول أولاً.";
      token.focus();
      return;
    }
    fetchButton.disabled = true;
    saveButton.disabled = true;
    raw.style.display = "none";
    raw.textContent = "";
    originalText = null;
    status.textContent = "جارٍ الاتصال بخدمة الاختبار وجلب رد المورد الخام...";
    try {
      const response = await fetch("/raw-view", {
        method: "GET",
        headers: { "Authorization": "Bearer " + access },
        cache: "no-store"
      });
      if (!response.ok) {
        let message = "فشل جلب رد المورد (HTTP " + response.status + ").";
        try {
          const data = await response.json();
          if (data.error) message = data.error;
          if (data.requestId) message += "\\nرقم التتبع: " + data.requestId;
          if (data.supplierStatus) message += "\\nحالة المورد: " + data.supplierStatus;
        } catch (_) {}
        throw new Error(message);
      }
      originalText = await response.text();
      raw.textContent = originalText;
      raw.style.display = "block";
      saveButton.disabled = false;
      status.textContent = "تم جلب الرد الخام بنجاح. عدد الأحرف: " +
        originalText.length.toLocaleString("en") +
        ". لم نحلل المحتوى ولم نغيّر أي حقل أو قيمة.";
    } catch (error) {
      status.textContent = "تعذّر جلب الكتالوج: " +
        (error && error.message ? error.message : String(error));
    } finally {
      fetchButton.disabled = false;
    }
  });

  saveButton.addEventListener("click", () => {
    if (originalText === null) return;
    const blob = new Blob([originalText], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "alayhamcell-provider-raw-verbatim.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    status.textContent = "تم تنزيل النص الخام نفسه دون تحليل أو إعادة تنسيق.";
  });
})();
`);
});

app.get("/inspect", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.type("html").send(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>فحص كتالوج المورد بالكامل</title>
<style>body{font:16px system-ui;max-width:900px;margin:24px auto;padding:0 16px;line-height:1.7;color:#17202a}input,button{display:block;width:100%;box-sizing:border-box;padding:12px;margin:10px 0 18px;border-radius:9px}input{border:1px solid #aaa}button{background:#175c9e;color:white;border:0;font-weight:700}button:disabled{opacity:.55}.stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.stat{background:#f2f4f7;padding:10px;border-radius:8px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f2f4f7;padding:12px;border-radius:8px;direction:ltr;text-align:left}</style>
<h2>فحص جميع خدمات AlayhamCell ومقارنتها بكتالوج المتجر</h2>
<p>الفحص الآن يتم على السيرفر مباشرة: يجلب قائمة المورد وبيانات الحساب، ثم يقارنها بآخر نسخة معتمدة من كتالوج ابن العرب ستور. لا حاجة لاختيار ملفات أو تنزيلها أو رفعها.</p>
<label>مفتاح الوصول لخدمة الاختبار</label><input id="token" type="password" autocomplete="off" placeholder="أدخل مفتاح الوصول الذي استخدمته سابقاً">
<button id="run">جلب وفحص جميع الخدمات الآن</button><p id="status">جاهز. لن يتم تنفيذ شراء أو check أو أي تعديل على البيانات.</p>
<div class="stats" id="stats"></div>
<h3>تفاصيل الاختلافات المكتشفة</h3><pre id="findings">لم يبدأ الفحص بعد.</pre>
<script>
const el=id=>document.getElementById(id);
el('run').addEventListener('click',async()=>{
 const token=el('token').value.trim();
 if(!token){el('status').textContent='أدخل مفتاح الوصول أولاً.';return;}
 el('run').disabled=true;el('status').textContent='جارٍ جلب بيانات المورد والكتالوج المعتمد ومقارنتهما على السيرفر...';
 el('stats').innerHTML='';el('findings').textContent='الفحص قيد التنفيذ...';
 try{
  let response;
  try {
   response=await fetch('/audit',{method:'POST',headers:{Authorization:'Bearer '+token},cache:'no-store'});
  } catch(networkError) {
   throw new Error('تعذّر الاتصال بخدمة الاختبار: '+(networkError.message||'Network error'));
  }
  const responseText=await response.text();
  let data=null;
  try { data=responseText ? JSON.parse(responseText) : null; }
  catch(parseError) {
   const contentType=response.headers.get('content-type')||'غير محدد';
   const preview=responseText.slice(0,500).replace(/\\s+/g,' ').trim();
   throw new Error('رد غير صالح من السيرفر (HTTP '+response.status+'، '+contentType+'). محتوى الرد: '+(preview||'[فارغ]'));
  }
  if(!data)throw new Error('السيرفر أعاد رداً فارغاً (HTTP '+response.status+').');
  if(!response.ok||!data.ok)throw new Error(data.error||('HTTP '+response.status));
  el('stats').innerHTML=Object.entries(data.counts||{}).map(([k,v])=>'<div class="stat"><b>'+k+'</b><br>'+v+'</div>').join('');
  el('findings').textContent=JSON.stringify({reportId:data.reportId,profileCurrency:data.profileCurrency,findings:data.findings},null,2);
  el('status').textContent='اكتملت المقارنة على السيرفر. رقم التقرير: '+data.reportId+' — لم يتم رفع أي ملف ولم تُجرَ أي كتابة أو عملية شراء.';
 }catch(error){el('status').textContent='تعذّر إكمال الفحص: '+error.message;}
 finally{el('run').disabled=false;}
});
</script></html>`);
});

app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!authorized(req)) return res.status(401).json({ ok: false, error: "Unauthorized." });
  if (!(req.method === "GET" || (req.method === "POST" && req.path === "/audit"))) return res.status(405).json({ ok: false, error: "Method not allowed." });
  next();
});

app.post("/audit", async (_req, res) => {
  if (!process.env.ALAYHAMCELL_API_TOKEN) return res.status(503).json({ ok: false, error: "Supplier API token is not configured on the test service." });
  const reportId = randomUUID();
  try {
    const [productsResult, profileResult, approvedResponse] = await Promise.all([
      fetchAlayhamRawJson({ endpoint: "/client/api/products", apiToken: process.env.ALAYHAMCELL_API_TOKEN, timeoutMs: 30000, maxBytes: 12 * 1024 * 1024 }),
      fetchAlayhamRawJson({ endpoint: "/client/api/profile", apiToken: process.env.ALAYHAMCELL_API_TOKEN, timeoutMs: 20000, maxBytes: 2 * 1024 * 1024 }),
      Promise.resolve({ ok: true })
    ]);
    const report = compareCatalog({
      supplierParsed: productsResult.parsed,
      supplierRawText: productsResult.rawText,
      profileParsed: profileResult.parsed,
      approvedCatalog
    });
    const { supplierProducts, ...publicReport } = report;
    const logPayload = JSON.stringify({ reportId, ...publicReport });
    const chunkSize = 3200;
    const chunks = [];
    for (let i = 0; i < logPayload.length; i += chunkSize) chunks.push(logPayload.slice(i, i + chunkSize));
    console.log(JSON.stringify({ event: "catalog_audit_started", reportId, approvedCatalogUpdatedAt: report.approvedCatalogUpdatedAt }));
    chunks.forEach((data, index) => console.log(JSON.stringify({ event: "catalog_audit_report_chunk", reportId, index, total: chunks.length, data })));

    // Read-only full-record samples: preserve each supplier object as its original raw JSON text.
    const selectedIndexes = [0, 2, 11, 23].filter(index => supplierProducts[index]?.raw);
    const priced = supplierProducts
      .map((product, index) => ({ index, raw: product.raw, price: Number(product.priceRaw) }))
      .filter(item => item.raw && Number.isFinite(item.price));
    if (priced.length) {
      const lowest = [...priced].sort((a, b) => a.price - b.price)[0];
      const highest = [...priced].sort((a, b) => b.price - a.price)[0];
      for (const item of [lowest, highest]) if (!selectedIndexes.includes(item.index)) selectedIndexes.push(item.index);
    }
    const samplePayload = JSON.stringify({
      reportId,
      sampleIndexes: selectedIndexes,
      samples: selectedIndexes.map(index => ({ index, raw: supplierProducts[index].raw }))
    });
    const sampleChunkSize = 2200;
    const sampleTotal = Math.ceil(samplePayload.length / sampleChunkSize);
    for (let i = 0; i < samplePayload.length; i += sampleChunkSize) {
      console.log(JSON.stringify({
        event: "catalog_audit_full_sample_chunk",
        reportId,
        index: Math.floor(i / sampleChunkSize),
        total: sampleTotal,
        data: samplePayload.slice(i, i + sampleChunkSize)
      }));
    }
    console.log(JSON.stringify({ event: "catalog_audit_completed", reportId, counts: report.counts, fullSampleCount: selectedIndexes.length }));
    return res.status(200).json({ ok: true, reportId, generatedAt: report.generatedAt, profileCurrency: report.profileCurrency, counts: report.counts, findings: report.findings });
  } catch (err) {
    console.error(JSON.stringify({ event: "catalog_audit_failed", reportId, message: String(err.message || "Audit failed").slice(0, 300) }));
    return res.status(502).json({ ok: false, reportId, error: err.message || "Audit failed." });
  }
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

app.get("/raw-view", async (_req, res) => {
  if (!process.env.ALAYHAMCELL_API_TOKEN) {
    return res.status(503).json({ ok: false, error: "Supplier API token is not configured on the test service." });
  }
  try {
    const result = await fetchAlayhamRawJson({
      endpoint: "/client/api/products",
      apiToken: process.env.ALAYHAMCELL_API_TOKEN,
      timeoutMs: 30000,
      maxBytes: 12 * 1024 * 1024
    });
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", 'inline; filename="alayhamcell-provider-raw-verbatim.json"');
    return res.status(200).send(result.rawText);
  } catch (err) {
    console.error(JSON.stringify({
      event: "supplier_raw_notebook_error",
      endpoint: "/client/api/products",
      supplierStatus: err.supplierStatus || null,
      requestId: err.requestId || null,
      contentType: err.supplierContentType || null
    }));
    return res.status(err.statusCode || 502).json({
      ok: false,
      error: err.message || "Supplier raw request failed.",
      supplierStatus: err.supplierStatus || null,
      requestId: err.requestId || null
    });
  }
});

app.get("/catalog", (_req, res) => sendRaw("/client/api/products", "alayhamcell-original-products.json", res));
app.get("/profile", (_req, res) => sendRaw("/client/api/profile", "alayhamcell-original-profile.json", res));

const port = Number(process.env.PORT || 10000);
app.listen(port, "0.0.0.0", () => {
  console.log("AlayhamCell raw read-only test service listening.");
  // One-shot internal audit: uses the service's own secrets, never exposes them,
  // and performs supplier GET requests only. Enable only for the isolated test run.
  if (process.env.RUN_CATALOG_AUDIT_ON_START === "true") {
    (async () => {
      const reportId = randomUUID();
      try {
        if (!process.env.ALAYHAMCELL_API_TOKEN) throw new Error("Supplier API token is not configured.");
        const [productsResult, profileResult] = await Promise.all([
          fetchAlayhamRawJson({ endpoint: "/client/api/products", apiToken: process.env.ALAYHAMCELL_API_TOKEN, timeoutMs: 30000, maxBytes: 12 * 1024 * 1024 }),
          fetchAlayhamRawJson({ endpoint: "/client/api/profile", apiToken: process.env.ALAYHAMCELL_API_TOKEN, timeoutMs: 20000, maxBytes: 2 * 1024 * 1024 })
        ]);
        const report = compareCatalog({
          supplierParsed: productsResult.parsed,
          supplierRawText: productsResult.rawText,
          profileParsed: profileResult.parsed,
          approvedCatalog
        });
        const { supplierProducts, ...publicReport } = report;
        const payload = JSON.stringify({ reportId, ...publicReport });
        const chunkSize = 3000;
        const total = Math.ceil(payload.length / chunkSize);
        console.log(JSON.stringify({ event: "startup_catalog_audit_started", reportId }));
        for (let i = 0; i < payload.length; i += chunkSize) {
          console.log(JSON.stringify({ event: "startup_catalog_audit_chunk", reportId, index: Math.floor(i / chunkSize), total, data: payload.slice(i, i + chunkSize) }));
        }
        console.log(JSON.stringify({ event: "startup_catalog_audit_completed", reportId, counts: report.counts }));
      } catch (err) {
        console.error(JSON.stringify({ event: "startup_catalog_audit_failed", reportId, message: String(err.message || "Audit failed").slice(0, 300) }));
      }
    })();
  }
});
