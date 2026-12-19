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

app.get("/inspect", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.type("html").send(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>فحص كتالوج المورد بالكامل</title>
<style>body{font:16px system-ui;max-width:900px;margin:24px auto;padding:0 16px;line-height:1.7;color:#17202a}input,button{display:block;width:100%;box-sizing:border-box;padding:12px;margin:10px 0 18px}button{background:#175c9e;color:white;border:0;border-radius:9px;font-weight:700}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f2f4f7;padding:12px;border-radius:8px;direction:ltr;text-align:left}.stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.stat{background:#f2f4f7;padding:10px;border-radius:8px}small{color:#555}</style>
<h2>فحص كتالوج AlayhamCell بالكامل</h2><p>اختر ملف المنتجات وملف الحساب اللذين نزّلتهما. الفحص يتم محلياً داخل متصفحك، ولا تُرفع الملفات أو محتوياتها إلى الخادم.</p>
<label>ملف المنتجات الخام JSON</label><input id="p" type="file" accept=".json,application/json">
<label>ملف الحساب الخام JSON</label><input id="a" type="file" accept=".json,application/json">
<button id="go">فحص جميع الخدمات بضغطة واحدة</button><p id="status">بانتظار اختيار الملفين.</p><div class="stats" id="stats"></div>
<h3>تقرير فحص الخدمات</h3><pre id="report">—</pre><h3>معلومات الحساب ذات الصلة</h3><pre id="account">—</pre><button id="save" disabled>تنزيل تقرير الفحص الكامل JSON</button>
<small>ملاحظة: هذا تدقيق لبيانات المورد الخام والتغيّرات الظاهرة فيها، وليس تنفيذ طلبات شراء أو اختباراً تشغيلياً لمسارات الشراء. لا يتم استدعاء check أو purchase.</small>
<script>
const $=id=>document.getElementById(id);let output=null;
function objectAt(t,pos){let stack=[],q=false,e=false;for(let i=0;i<=pos;i++){const c=t[i];if(q){if(e)e=false;else if(c.charCodeAt(0)===92)e=true;else if(c==='"')q=false;continue}if(c==='"'){q=true;continue}if(c==='{')stack.push(i);else if(c==='}')stack.pop()}const start=stack[stack.length-1];if(start==null)return null;let d=0;q=false;e=false;for(let i=start;i<t.length;i++){const c=t[i];if(q){if(e)e=false;else if(c.charCodeAt(0)===92)e=true;else if(c==='"')q=false;continue}if(c==='"'){q=true;continue}if(c==='{')d++;else if(c==='}'&&--d===0)return t.slice(start,i+1)}return null}
function rawRecords(raw){
  const parsed=JSON.parse(raw),records=[],seen=new Set(),idKeys=['providerProductId','product_id','productId','id'],rawById=new Map();
  // Locate original object slices without regex escaping or converting raw numeric values.
  for(const key of idKeys){
    let pos=0,needle='"'+key+'"';
    while((pos=raw.indexOf(needle,pos))!==-1){
      const snippet=objectAt(raw,pos);
      if(snippet){
        try{
          const obj=JSON.parse(snippet),value=obj&&obj[key];
          if(value!==undefined&&value!==null&&String(value).trim()!=='')rawById.set(key+':'+String(value),snippet);
        }catch{}
      }
      pos+=needle.length;
    }
  }
  function walk(v){
    if(!v||typeof v!=='object')return;
    if(Array.isArray(v)){v.forEach(walk);return}
    const idKey=idKeys.find(k=>v[k]!==undefined&&v[k]!==null&&String(v[k]).trim()!=='');
    if(idKey){
      const id=String(v[idKey]),key=idKey+':'+id;
      if(!seen.has(key)){seen.add(key);records.push({id,idKey,parsed:v,raw:rawById.get(key)||JSON.stringify(v)})}
    }
    Object.values(v).forEach(walk);
  }
  walk(parsed);return records;
}
function scalar(obj,keys){for(const k of keys)if(obj[k]!==undefined&&obj[k]!==null&&typeof obj[k]!=='object')return String(obj[k]);return ''}
function rawScalar(raw,keys){
  for(const k of keys){
    const needle='"'+k+'"';let pos=raw.indexOf(needle);
    if(pos<0)continue;
    pos=raw.indexOf(':',pos+needle.length);if(pos<0)continue;pos++;
    while(pos<raw.length&&/\\s/.test(raw[pos]))pos++;
    const start=pos;let quoted=false,escaped=false;
    while(pos<raw.length){
      const ch=raw[pos];
      if(quoted){if(escaped)escaped=false;else if(ch.charCodeAt(0)===92)escaped=true;else if(ch==='"')quoted=false}
      else if(ch==='"')quoted=true;
      else if(ch===','||ch==='}'||ch===']')break;
      pos++;
    }
    const value=raw.slice(start,pos).trim();if(value)return value;
  }
  return '';
}
function accountSummary(raw){const d=JSON.parse(raw),out=[];function walk(v,path){if(Array.isArray(v)){v.forEach((x,i)=>walk(x,path+'['+i+']'));return}if(v&&typeof v==='object')for(const [k,x] of Object.entries(v)){if(/currency|balance|credit|wallet/i.test(k)&&x!==null&&typeof x!=='object')out.push(path+'.'+k+': '+String(x));walk(x,path+'.'+k)}}walk(d,'profile');return out.length?out.join('\\n'):'لم تظهر حقول واضحة للعملة أو الرصيد؛ تم إخفاء بقية بيانات الحساب.'}
$('go').onclick=async()=>{try{if(!$('p').files[0]||!$('a').files[0])throw Error('اختر الملفين أولاً.');$('status').textContent='جارٍ فحص جميع الخدمات محلياً...';const [pt,at]=await Promise.all([$ ('p').files[0].text(),$('a').files[0].text()]);const records=rawRecords(pt);if(!records.length)throw Error('لم يتم العثور على سجلات خدمات بمعرّفات معروفة.');const rows=records.map(r=>({id:r.id,idField:r.idKey,name:scalar(r.parsed,['name','product_name','title','service']),category:scalar(r.parsed,['category','category_name']),priceRaw:rawScalar(r.raw,['price','amount','cost','selling_price','supplierPrice']),currency:scalar(r.parsed,['currency','currency_code']),available:scalar(r.parsed,['available','status','active','is_available']),raw:r.raw}));const counts={total:rows.length,withPrice:rows.filter(x=>x.priceRaw).length,withoutPrice:rows.filter(x=>!x.priceRaw).length,withCurrency:rows.filter(x=>x.currency).length,unavailable:rows.filter(x=>/false|0|inactive|disabled|unavailable/i.test(x.available)).length};output={generatedAt:new Date().toISOString(),mode:'local-read-only-raw-catalog-audit',counts,services:rows};$('stats').innerHTML=Object.entries(counts).map(([k,v])=>'<div class="stat"><b>'+k+'</b><br>'+v+'</div>').join('');$('report').textContent=rows.map(x=>'ID: '+x.id+' | '+(x.name||'(بدون اسم)')+' | category: '+x.category+' | price raw: '+(x.priceRaw||'(غير موجود)')+' | currency: '+(x.currency||'(غير محددة)')+' | status: '+(x.available||'(غير محدد)')).join('\\n');$('account').textContent=accountSummary(at);$('save').disabled=false;$('status').textContent='اكتمل الفحص المحلي لجميع السجلات التي أمكن تحديد معرّفاتها: '+rows.length+' خدمة. لم يتم رفع أي ملف.'}catch(e){$('status').textContent='تعذّر الفحص: '+e.message}}
$('save').onclick=()=>{if(!output)return;const blob=new Blob([JSON.stringify(output,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='alayhamcell-full-catalog-audit.json';a.click();URL.revokeObjectURL(url)};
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
