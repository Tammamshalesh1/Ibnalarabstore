const DIAGNOSTICS_ENDPOINT = "https://ibnalarabstore-telegram.onrender.com/api/diagnostics/client-error";
const nativeFetch = typeof window !== "undefined" ? window.fetch.bind(window) : null;

function safeText(value: unknown, maxLength = 1800): string {
  return String(value ?? "")
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g, "[TOKEN]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL]")
    .replace(/(https?:\/\/[^\s?]+)\?[^\s]*/gi, "$1?[REDACTED]")
    .slice(0, maxLength);
}

export function reportClientError(input: {
  type: string;
  message: unknown;
  stack?: unknown;
  source?: unknown;
  line?: number;
  column?: number;
  method?: string;
  httpStatus?: number;
  durationMs?: number;
  online?: boolean | null;
  occurredAt?: string;
}): void {
  if (!nativeFetch) return;
  const payload = {
    type: safeText(input.type, 48),
    message: safeText(input.message, 1000),
    stack: safeText(input.stack, 2500),
    source: safeText(input.source, 240),
    line: Number.isSafeInteger(input.line) ? input.line : null,
    column: Number.isSafeInteger(input.column) ? input.column : null,
    method: safeText(input.method, 12),
    httpStatus: Number.isSafeInteger(input.httpStatus) ? input.httpStatus : null,
    durationMs: Number.isFinite(input.durationMs) && Number(input.durationMs) >= 0 ? Math.round(Number(input.durationMs)) : null,
    online: typeof input.online === "boolean" ? input.online : (typeof navigator !== "undefined" ? navigator.onLine : null),
    occurredAt: input.occurredAt || new Date().toISOString()
  };
  void nativeFetch(DIAGNOSTICS_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    keepalive: true,
    mode: "cors"
  }).catch(() => undefined);
}

let installed = false;
export function installGlobalErrorReporting(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  let offlineSince: number | null = null;

  window.addEventListener("offline", () => {
    offlineSince = Date.now();
    reportClientError({
      type: "network_offline",
      message: "انقطع اتصال المتصفح بالشبكة.",
      occurredAt: new Date(offlineSince).toISOString(),
      online: false
    });
  });

  window.addEventListener("online", () => {
    const restoredAt = Date.now();
    if (offlineSince !== null) {
      reportClientError({
        type: "network_connection_restored",
        message: "عاد اتصال المتصفح بالشبكة بعد انقطاع.",
        occurredAt: new Date(offlineSince).toISOString(),
        durationMs: restoredAt - offlineSince,
        online: true
      });
      offlineSince = null;
    }
  });

  window.addEventListener("error", (event) => {
    const target = event.target;
    if (target && target !== window) {
      const element = target as HTMLElement;
      reportClientError({
        type: "resource_load_error",
        message: "تعذر تحميل مورد في الصفحة",
        source: element instanceof HTMLImageElement ? element.currentSrc : element instanceof HTMLScriptElement ? element.src : element instanceof HTMLLinkElement ? element.href : ""
      });
      return;
    }
    reportClientError({
      type: "window_error",
      message: event.message || "Unknown browser error",
      stack: event.error instanceof Error ? event.error.stack : "",
      source: event.filename,
      line: event.lineno,
      column: event.colno
    });
  }, true);

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    reportClientError({
      type: "unhandled_promise_rejection",
      message: reason instanceof Error ? reason.message : reason,
      stack: reason instanceof Error ? reason.stack : ""
    });
  });

  if (nativeFetch) {
    window.fetch = (async (...args: Parameters<typeof fetch>) => {
      const requestInput = args[0];
      let source = "";
      let method = "GET";
      try {
        const rawUrl = requestInput instanceof Request ? requestInput.url : String(requestInput);
        source = new URL(rawUrl, window.location.origin).pathname;
        method = String(args[1]?.method || (requestInput instanceof Request ? requestInput.method : "GET")).toUpperCase();
      } catch {
        source = "unknown";
      }
      // The diagnostic delivery request itself must never recursively generate diagnostics.
      if (source === new URL(DIAGNOSTICS_ENDPOINT).pathname) return nativeFetch(...args);

      const startedAt = Date.now();
      try {
        const response = await nativeFetch(...args);
        if (response.status >= 400) {
          reportClientError({
            type: response.status >= 500 ? "http_server_error" : "http_request_error",
            message: "HTTP " + response.status + (response.statusText ? " " + response.statusText : ""),
            source,
            method,
            httpStatus: response.status,
            durationMs: Date.now() - startedAt
          });
        }
        return response;
      } catch (error) {
        reportClientError({
          type: "network_request_error",
          message: error instanceof Error ? error.message : error,
          stack: error instanceof Error ? error.stack : "",
          source,
          method,
          durationMs: Date.now() - startedAt,
          online: typeof navigator !== "undefined" ? navigator.onLine : null
        });
        throw error;
      }
    }) as typeof window.fetch;
  }
}