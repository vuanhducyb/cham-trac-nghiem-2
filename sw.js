/* Bộ nhớ đệm: có mạng thì lấy bản mới nhất, mất mạng thì dùng bản đã lưu. */
var CACHE = 'ctnb-' + '40d2b95d', FILES = ['./', 'index.html', 'omr.js', 'xls.js', 'app.js', 'xlsx.full.min.js', 'peerjs.min.js', 'qrcode.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png'];
self.addEventListener('install', function (e) { e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); })); });
self.addEventListener('activate', function (e) { e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE && k.indexOf('ctnb-') === 0; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); })); });
self.addEventListener('fetch', function (e) {
  var r = e.request; if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  var net = r.mode === 'navigate' ? new Request(r.url, { cache: 'no-cache' }) : r;      // trang chính: luôn hỏi máy chủ xem có bản mới
  e.respondWith(fetch(net).then(function (res) { if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(r, copy); }); } return res; })
    .catch(function () { return caches.match(r, { ignoreSearch: true }).then(function (m) { return m || caches.match('index.html'); }); }));
});
