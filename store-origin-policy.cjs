const STORE_ORIGIN = "https://ibnalarabstore-d92cf.web.app";
const VERCEL_PRODUCTION_ORIGIN = "https://ibnalarabstore.vercel.app";
const VERCEL_PREVIEW_HOST = /^ibnalarabstore-[a-z0-9-]+-tammam2\.vercel\.app$/i;

function isAllowedStoreMaintenanceOrigin(origin) {
  const value = String(origin || "").trim();
  if (!value) return true;
  if (value === STORE_ORIGIN || value === VERCEL_PRODUCTION_ORIGIN) return true;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && parsed.origin === value && VERCEL_PREVIEW_HOST.test(parsed.hostname);
  } catch (_) {
    return false;
  }
}

module.exports = { isAllowedStoreMaintenanceOrigin };
