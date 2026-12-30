import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";

const queryClient = new QueryClient();

/* إلا وقع خطأ في العرض، ما تبقاش صفحة بيضاء: كنبينو رسالة وزر إعادة */
class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div dir="rtl" lang="ar" style={{ padding: 24, textAlign: "center", fontFamily: "system-ui, sans-serif" }}>
        <p style={{ fontSize: 20, fontWeight: 700 }}>وقع مشكل في العرض</p>
        <p>عاود تحميل الصفحة، وإلا بقى المشكل صيفط لينا شنو بان ليك.</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{ minHeight: 52, padding: "0 24px", fontSize: 18, fontWeight: 700, borderRadius: 16 }}
        >
          عاود التحميل
        </button>
      </div>
    );
  }
}

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("missing root element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </QueryClientProvider>
  </StrictMode>,
);
