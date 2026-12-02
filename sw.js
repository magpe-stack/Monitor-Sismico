/* Service Worker. Ao publicar qualquer alteração, incremente VERSION. */
'use strict';
const VERSION = '1.1.0';
const CACHE = 'sismo-shell-v' + VERSION;
importScripts('config.js', 'js/core.js');

const LOCAL = [
  './', 'index.html', 'styles.css', 'config.js', 'js/core.js', 'js/app.js', 'js/sismografo-core.js', 'js/sismografo.js', 'js/pwa.js',
  'manifest.json', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/badge-96.png'
];
const CDN = [
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(LOCAL.map((u) => new Request(u, { cache: 'reload' })));
    // Falha no CDN não impede a instalação: o app funciona sem mapa.
    await Promise.allSettled(CDN.map((u) => cache.add(new Request(u, { mode: 'cors' }))));
    // Sem skipWaiting aqui: a troca de versão é decidida pelo usuário.
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith('sismo-shell-') && n !== CACHE)
      .map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

/*
 * Só o app shell passa pelo cache. Os dados do USGS NÃO são interceptados (o
 * snapshot offline fica no IndexedDB, com horário) e os tiles do OpenStreetMap
 * também não (a política deles proíbe uso offline).
 */
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin && !CDN.includes(url.href)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (req.mode === 'navigate') {
      return (await cache.match('index.html')) || fetch(req);
    }
    const hit = await cache.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && CDN.includes(url.href)) cache.put(req, res.clone());
    return res;
  })());
});

async function visibleClients() {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return all.filter((c) => c.visibilityState === 'visible');
}

/* Atualiza em segundo plano o snapshot do último filtro usado e verifica alertas. */
async function backgroundRefresh() {
  const key = await Sismo.getMeta('lastFeedKey', '2.5_day');
  await Sismo.put('snapshots', await Sismo.fetchSnapshot(key));
  const visible = await visibleClients();
  await Sismo.checkAlerts({ registration: self.registration, appVisible: visible.length > 0 });
  visible.forEach((c) => c.postMessage({ type: 'DATA_UPDATED' }));
}

self.addEventListener('sync', (event) => {
  if (event.tag === 'refresh-quakes') event.waitUntil(backgroundRefresh());
});
self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'quake-check') event.waitUntil(backgroundRefresh());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

/* Push real, enviado por server/push-server.mjs. userVisibleOnly exige sempre exibir algo. */
self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let ev = null;
    try { ev = event.data.json().event; } catch (e) { /* payload ausente ou inválido */ }
    if (!ev || !Array.isArray(ev.ids)) {
      await self.registration.showNotification('Monitor Sísmico', {
        body: 'Há atualização sísmica. Abra o app para ver os dados do USGS.',
        tag: 'sismo-push', icon: 'icons/icon-192.png', data: {}
      });
      return;
    }
    const isNew = await Sismo.claimEvent(ev);
    await Sismo.showEventNotification(self.registration, ev, isNew ? {} : { silent: true });
    if (isNew && (await visibleClients()).length === 0) {
      const unseen = new Set(await Sismo.getMeta('unseen', []));
      unseen.add(ev.id);
      await Sismo.setMeta('unseen', Array.from(unseen));
      await Sismo.updateBadge(unseen.size);
    }
  })());
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const cfg = self.SISMO_CONFIG;
    if (!cfg.pushServerUrl || !event.oldSubscription) return;
    const subscription = await self.registration.pushManager.subscribe(event.oldSubscription.options);
    const settings = await Sismo.getSettings();
    await fetch(cfg.pushServerUrl.replace(/\/$/, '') + '/subscribe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription, minMag: settings.alertMinMag })
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const id = event.notification.data && event.notification.data.id;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = all.find((c) => c.url.startsWith(self.registration.scope));
    if (client) {
      await client.focus();
      if (id) client.postMessage({ type: 'OPEN_EVENT', id });
    } else {
      await self.clients.openWindow(id ? './?evento=' + encodeURIComponent(id) : './');
    }
  })());
});
