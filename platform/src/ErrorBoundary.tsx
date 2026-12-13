import React from "react";
import { reportClientError } from "./error-reporting";

type Props = { children: React.ReactNode };
type State = { failed: boolean };

export default class ErrorBoundary extends React.Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    reportClientError({
      type: "react_render_error",
      message: error.message,
      stack: [error.stack, info.componentStack].filter(Boolean).join("\\n")
    });
  }

  render(): React.ReactNode {
    if (this.state.failed) {
      return (
        <main role="alert" style={{ minHeight: "60vh", display: "grid", placeContent: "center", gap: 12, padding: 24, textAlign: "center" }}>
          <h2>حدث خطأ أثناء عرض الصفحة</h2>
          <p>تم تسجيل تفاصيل العطل تلقائياً. أعد تحميل الصفحة للمتابعة.</p>
          <button type="button" onClick={() => window.location.reload()}>إعادة تحميل الصفحة</button>
        </main>
      );
    }
    return this.props.children;
  }
}
