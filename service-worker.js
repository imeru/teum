/* 틈(TEUM) service worker — 오프라인 캐시 */
// 배포본에서만 앱 파일의 내용으로 계산한 이름을 넣는다. 제품 버전과 독립적이다.
const CACHE = 'teum-local';
const ASSETS = ['./','./index.html','./privacy.html','./app.js','./constants.js','./helpers.js','./logic.js','./supabase.js','./styles.css','./manifest.json',
  './vendor/quill.js','./vendor/quill.snow.css','./vendor/PretendardVariable.woff2','./vendor/PoorStory.woff2','./vendor/HiMelody.woff2','./vendor/perfect-freehand.js',
  './icons/icon-192.png','./icons/icon-512.png','./icons/logo-symbol-tight.svg',
  './icons/teum-logo-horizontal.svg'];

self.addEventListener('install', e => {
  // 이전 배포의 HTTP 캐시가 살아 있어도 새 버전의 파일을 한 번에 받아야 한다.
  const requests = ASSETS.map(path => new Request(new URL(path, self.registration.scope), {cache:'reload'}));
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(requests)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => /^teum-(?:v\d+|local|assets-[a-f0-9]{16})$/.test(k) && k !== CACHE)
      .map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // 최신 배포 확인용 요청에는 저장된 응답을 돌려주지 않는다.
  if (e.request.cache === 'no-store' || e.request.method !== 'GET' || url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;
  e.respondWith(
    caches.match(e.request, {cacheName:CACHE}).then(cached =>
      cached || fetch(e.request).then(res => {
        if (res.ok && !url.search) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy)).catch(()=>{});
        }
        return res;
      }).catch(() => cached))
  );
});
