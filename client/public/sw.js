// FitnessForge service worker：讓 PWA 沒網路也打得開、看得到上次的資料、能新增記錄。
//
// - 頁面（navigation）：先連網，失敗就用快取的 index.html（SPA，所有路由同一份）。
// - /assets/*（Vite 打包、檔名帶 hash）：快取優先，不會變。
// - /voice/*（預錄語音 mp3）：快取優先，用過一次離線也能唸。
// - GET /api/*：先連網、成功就更新快取；失敗才用快取（離線時看到的是上次的資料）。
// - 非 GET（新增／修改／刪除）一律不攔，直接走網路；離線新增由前端的離線佇列處理
//   （client/src/lib/offline-sync.ts），不在這裡排隊，避免兩套重送機制互相重複。
// - 登出（POST /api/auth/logout）時清掉 API 快取，別人拿到這台裝置看不到上一位的資料。

const VERSION = "v1";
const SHELL_CACHE = `ff-shell-${VERSION}`;
const ASSET_CACHE = `ff-assets-${VERSION}`;
const API_CACHE = `ff-api-${VERSION}`;
const KEEP = [SHELL_CACHE, ASSET_CACHE, API_CACHE];

const scopeUrl = new URL(self.registration.scope);
const base = scopeUrl.pathname.replace(/\/$/, ""); // 網域根部署時是 ""
const INDEX_URL = `${base}/`;
const SHELL_FILES = [INDEX_URL, `${base}/manifest.webmanifest`, `${base}/icon-192.png`, `${base}/icon-512.png`, `${base}/favicon.png`];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => Promise.all(SHELL_FILES.map((url) => cache.add(url).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("ff-") && !KEEP.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(request, cacheName, fallbackUrl) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(fallbackUrl ?? request, response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(fallbackUrl ?? request);
    if (cached) return cached;
    throw error;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  // 只存完整回應：<audio> 會發 Range 請求拿到 206，Cache API 不收部分內容
  if (response.status === 200) cache.put(request, response.clone()).catch(() => undefined);
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname.slice(base.length) || "/";

  if (request.method !== "GET") {
    if (request.method === "POST" && path === "/api/auth/logout") {
      event.respondWith(
        fetch(request).then((response) => {
          caches.delete(API_CACHE);
          return response;
        }),
      );
    }
    return; // 其他寫入直接走網路
  }

  if (request.mode === "navigate") {
    // 登入流程（/api/auth/login、callback）是伺服器轉址，不能拿快取頁面頂替
    if (path.startsWith("/api/")) return;
    event.respondWith(
      networkFirst(request, SHELL_CACHE, INDEX_URL).catch(() =>
        new Response("目前離線，且這台裝置還沒有快取過頁面。請連上網路後再開一次。", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      ),
    );
    return;
  }

  // /assets/*（檔名帶 hash）與 /voice/*（預錄語音，沒有語音合成的瀏覽器才會用到）都快取優先
  if (path.startsWith("/assets/") || path.startsWith("/voice/")) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (path.startsWith("/api/")) {
    if (path.startsWith("/api/auth/login") || path.startsWith("/api/auth/callback") || path.startsWith("/api/public/")) return;
    event.respondWith(
      networkFirst(request, API_CACHE).catch(
        () =>
          new Response(JSON.stringify({ error: "目前離線，這份資料還沒有快取" }), {
            status: 503,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          }),
      ),
    );
  }
});
