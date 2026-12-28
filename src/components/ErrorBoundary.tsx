import React from "react";
import { RefreshCw, X } from "lucide-react";
import { api } from "../lib/api";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * Prevents unexpected React render errors from stranding a frameless window
 * on a blank, unclosable screen.
 */
export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || "界面渲染出现异常",
    };
  }

  componentDidCatch(error: Error) {
    console.error("BQ UI ErrorBoundary caught:", error);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        className="flex h-screen w-screen flex-col items-center justify-center gap-3 rounded-xl border p-6 text-center shadow-lg"
        style={{
          background: "#f3f7f5",
          borderColor: "#c8d7d1",
          color: "#1e2e2a",
        }}
      >
        <div className="text-base font-semibold">界面遇到了一个小问题</div>
        <div className="max-w-xs break-words text-xs opacity-70">
          {this.state.message}
        </div>
        <div className="mt-1 flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white"
            style={{ background: "#1f766a" }}
          >
            <RefreshCw size={13} />
            重新加载
          </button>
          <button
            type="button"
            onClick={() => void api.closeCurrentWindow()}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-xs font-medium"
            style={{ borderColor: "#b8cbc4", background: "#ffffff" }}
          >
            <X size={13} />
            关闭窗口
          </button>
        </div>
      </div>
    );
  }
}
