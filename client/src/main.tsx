import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import "./v5.css";
import { BASE_PATH } from "@/lib/basePath";

// Root-relative fetch("/api/...") calls throughout the app need BASE_PATH
// prepended when deployed under a subpath -- patched globally here rather
// than editing every call site (see pf-cwh's basePath.ts for the same
// pattern/rationale).
if (BASE_PATH) {
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    if (typeof input === "string" && input.startsWith("/") && !input.startsWith(BASE_PATH + "/")) {
      input = BASE_PATH + input;
    }
    return originalFetch(input, init);
  };
}

createRoot(document.getElementById("root")!).render(<App />);

// PWA 離線：只在正式版註冊 service worker（開發模式的 Vite HMR 不能被快取擋住）。
// sw.js 放在 client/public，build 後在網站根目錄，scope 涵蓋整個 app。
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${BASE_PATH}/sw.js`, { scope: `${BASE_PATH}/` }).catch((error) => {
      console.warn("service worker 註冊失敗，離線功能不可用：", error);
    });
  });
}
