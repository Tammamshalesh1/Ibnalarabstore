const DIAGNOSTICS_ENDPOINT = "https://ibnalarabstore-telegram.onrender.com/api/diagnostics/client-error";
const nativeFetch = typeof window !== "undefined" ? window.fetch.bind(window) : null;

function safeText(value: unknown, maxLength = 1800): string {
  return String(value ?? "")
    .replace(/Bearer\\s+[A-Za-z0-9._~+\\/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{8,}\\b/g, "[TOKEN]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/gi, "[EMAIL]")
    .replace(/(https?:\\/\\/[^\\s?]+)\\?[^\\s]*/gi, "$1?[REDACTED]")
    .slice(0, maxLength);
}

export function reportClientError(input: {
  type: string;
  message: unknown;
  stack?: unknown;
  source?: unknown;
  line?: number;
  column?: number;
}): void {
  if (!nativeFetch) return;
  const payload = {
    type: safeText(input.type, 48),
    message: safeText(input.message, 1000),
    stack: safeText(input.stack, 2500),
    source: safeText(input.source, 240),
    line: Number.isSafeInteger(input.line) ? input.line : null,
    column: Number.isSafeInteger(input.column) ? input.column : null,
    occurredAt: new Date().toISOString()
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
      const input = args[0];
      let source = "";
      try {
        const rawUrl = input instanceof Request ? input.url : String(input);
        source = new URL(rawUrl, window.location.origin).pathname;
      } catch { source = "unknown"; }
      try {
        const response = await nativeFetch(...args);
        if (response.status >= 500) {
          reportClientError({
            type: "http_server_error",
            message: "HTTP " + response.status,
            source
          });
        }
        return response;
      } catch (error) {
        reportClientError({
          type: "network_request_error",
          message: error instanceof Error ? error.message : error,
          stack: error instanceof Error ? error.stack : "",
          source
        });
        throw error;
      }
    }) as typeof window.fetch;
  }
}
