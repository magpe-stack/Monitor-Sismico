/* Núcleo compartilhado entre a página e o Service Worker (script clássico, sem build). */
(function (root) {
  'use strict';

  const FEED_BASE = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/';
  const QUERY_URL = 'https://earthquake.usgs.gov/fdsnws/event/1/query';
  const WINDOWS = { hour: 36e5, day: 864e5, week: 7 * 864e5, month: 30 * 864e5 };

  /* ---------- Feeds e GeoJSON ---------- */
  function feedKey(minMag, windowName) {
    const level = minMag >= 4.5 ? '4.5' : minMag >= 2.5 ? '2.5' : minMag >= 1 ? '1.0' : 'all';
    return level + '_' + (WINDOWS[windowName] ? windowName : 'day');
  }
  const feedUrl = (key) => FEED_BASE + key + '.geojson';

  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  function normalizeFeature(f) {
    const p = (f && f.properties) || {};
    const c = (f && f.geometry && f.geometry.coordinates) || [];
    const lon = num(c[0]), lat = num(c[1]), time = num(p.time);
    if (!f || !f.id || lon === null || lat === null || time === null) return null;
    const ids = new Set(String(p.ids || '').split(',').filter(Boolean));
    ids.add(f.id);
    return {
      id: f.id,
      ids: Array.from(ids),
      lon, lat,
      depth: num(c[2]),            // km
      time,                        // epoch em milissegundos
      updated: num(p.updated),
      mag: num(p.mag),
      magType: p.magType || null,
      place: p.place || null,
      url: safeUsgsUrl(p.url),
      status: p.status || null,
      type: p.type || null,
      tsunami: num(p.tsunami),
      alert: p.alert || null,
      felt: num(p.felt)
    };
  }

  function safeUsgsUrl(u) {
    try {
      const url = new URL(u);
      return url.protocol === 'https:' && url.hostname === 'earthquake.usgs.gov' ? url.href : null;
    } catch (e) { return null; }
  }

  /* Remove duplicatas: o ID preferido de um evento pode mudar, mas `ids` lista todos. */
  function dedupe(events) {
    const out = [];
    const index = new Map();
    for (const ev of events) {
      const hit = ev.ids.find((i) => index.has(i));
      let pos;
      if (hit === undefined) {
        pos = out.push(ev) - 1;
      } else {
        pos = index.get(hit);
        const old = out[pos];
        const winner = (ev.updated || 0) >= (old.updated || 0) ? ev : old;
        out[pos] = Object.assign({}, winner, { ids: Array.from(new Set(old.ids.concat(ev.ids))) });
      }
      for (const i of out[pos].ids) index.set(i, pos);
    }
    return out;
  }

  function parseGeoJSON(json) {
    let features;
    if (json && json.type === 'FeatureCollection' && Array.isArray(json.features)) features = json.features;
    else if (json && json.type === 'Feature') features = [json];
    else throw new Error('Resposta do USGS em formato inesperado');
    return dedupe(features.map(normalizeFeature).filter(Boolean));
  }

  async function fetchJson(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(url, { signal: ctrl.signal, cache: 'no-cache' });
      if (!res.ok) throw new Error('USGS respondeu HTTP ' + res.status);
      return await res.json();
    } finally { clearTimeout(timer); }
  }

  async function fetchSnapshot(key) {
    const json = await fetchJson(feedUrl(key));
    const events = parseGeoJSON(json);
    return {
      key,
      url: feedUrl(key),
      fetchedAt: Date.now(),
      generated: (json.metadata && num(json.metadata.generated)) || Date.now(),
      events
    };
  }

  async function fetchEventById(id) {
    const json = await fetchJson(QUERY_URL + '?format=geojson&eventid=' + encodeURIComponent(id));
    return parseGeoJSON(json)[0] || null;
  }

  /* ---------- Cálculos e formatação ---------- */
  function haversineKm(lat1, lon1, lat2, lon2) {
    const rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
    return 6371.0088 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  const fmtMag = (m) => (m === null || m === undefined ? '?' : m.toFixed(1).replace('.', ','));
  const fmtKm = (v) => (v === null || v === undefined ? 'não informada' :
    v.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' km');
  const fmtDate = (ms, utc) => new Date(ms).toLocaleString('pt-BR', {
    dateStyle: 'short', timeStyle: 'medium', timeZone: utc ? 'UTC' : undefined
  }) + (utc ? ' UTC' : '');

  function eventSummary(ev) {
    return 'M ' + fmtMag(ev.mag) + ' • ' + (ev.place || 'local não informado') +
      ' • prof. ' + fmtKm(ev.depth) + ' • ' + fmtDate(ev.time, true);
  }

  /* Extrai um ID de evento de texto/URL compartilhado ou de parâmetro. */
  function extractEventId(text) {
    const m = /earthquake\.usgs\.gov\/earthquakes\/eventpage\/([A-Za-z0-9_]+)/.exec(text || '') ||
      /[?&]evento=([A-Za-z0-9_]+)/.exec(text || '');
    return m ? m[1] : null;
  }

  /* ---------- IndexedDB ---------- */
  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open('monitor-sismico', 1);
        req.onupgradeneeded = () => {
          req.result.createObjectStore('snapshots', { keyPath: 'key' });
          req.result.createObjectStore('meta', { keyPath: 'k' });
          req.result.createObjectStore('alerted', { keyPath: 'id' });
        };
        req.onsuccess = () => {
          req.result.onversionchange = () => { req.result.close(); dbPromise = null; };
          resolve(req.result);
        };
        req.onerror = () => { dbPromise = null; reject(req.error); };
      });
    }
    return dbPromise;
  }

  async function tx(store, mode, work) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      let result;
      work(t.objectStore(store), (v) => { result = v; });
      t.oncomplete = () => resolve(result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  }
  const get = (store, key) => tx(store, 'readonly', (s, done) => {
    const r = s.get(key); r.onsuccess = () => done(r.result);
  });
  const getAll = (store) => tx(store, 'readonly', (s, done) => {
    const r = s.getAll(); r.onsuccess = () => done(r.result);
  });
  const put = (store, value) => tx(store, 'readwrite', (s) => { s.put(value); });
  const getMeta = async (k, fallback) => {
    const row = await get('meta', k);
    return row ? row.v : fallback;
  };
  const setMeta = (k, v) => put('meta', { k, v });

  const DEFAULT_SETTINGS = { alerts: false, alertMinMag: 4.5, alertsSince: 0 };
  const getSettings = async () => Object.assign({}, DEFAULT_SETTINGS, await getMeta('settings', {}));

  /* ---------- Alertas e badge ---------- */
  /* Reserva atômica: devolve true só para a primeira chamada que vê o evento. */
  function claimEvent(ev) {
    return tx('alerted', 'readwrite', (store, done) => {
      let pending = ev.ids.length, seen = false;
      for (const id of ev.ids) {
        const r = store.get(id);
        r.onsuccess = () => {
          if (r.result) seen = true;
          if (--pending === 0) {
            for (const i of ev.ids) store.put({ id: i, at: Date.now() });
            done(!seen);
          }
        };
      }
    });
  }

  async function pruneAlerted() {
    const limit = Date.now() - 40 * 864e5;
    const old = (await getAll('alerted')).filter((r) => r.at < limit);
    if (old.length) await tx('alerted', 'readwrite', (s) => old.forEach((r) => s.delete(r.id)));
  }

  function isAlertable(ev, settings, now) {
    return ev.type === 'earthquake' && ev.mag !== null && ev.mag >= settings.alertMinMag &&
      ev.time >= settings.alertsSince - 15 * 6e4 && now - ev.time <= 6 * 36e5;
  }

  async function showEventNotification(registration, ev, extra) {
    await registration.showNotification('Sismo M ' + fmtMag(ev.mag), Object.assign({
      body: (ev.place || 'Local não informado') + '\nProfundidade ' + fmtKm(ev.depth) +
        ' • ' + fmtDate(ev.time) + '\nFonte: USGS (informativo, não é alerta oficial)',
      tag: 'sismo-' + ev.id,
      icon: 'icons/icon-192.png',
      badge: 'icons/badge-96.png',
      timestamp: ev.time,
      data: { id: ev.id }
    }, extra || {}));
  }

  async function updateBadge(count) {
    try {
      if (!('setAppBadge' in navigator)) return;
      if (count > 0) await navigator.setAppBadge(count);
      else await navigator.clearAppBadge();
    } catch (e) { /* o sistema pode recusar (app não instalado, por exemplo) */ }
  }

  async function clearUnseen() {
    await setMeta('unseen', []);
    await updateBadge(0);
  }

  /* Verifica o feed do limiar escolhido, notifica o que é novo e atualiza o badge. */
  async function checkAlerts({ registration, appVisible }) {
    const settings = await getSettings();
    if (!settings.alerts || !registration) return 0;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return 0;
    const snap = await fetchSnapshot(feedKey(settings.alertMinMag, 'day'));
    const now = Date.now();
    const fresh = [];
    for (const ev of snap.events.filter((e) => isAlertable(e, settings, now))) {
      if (await claimEvent(ev)) fresh.push(ev);
    }
    fresh.sort((a, b) => b.mag - a.mag);
    for (const ev of fresh.slice(0, 3)) await showEventNotification(registration, ev);
    if (fresh.length > 3) {
      await registration.showNotification('Mais ' + (fresh.length - 3) + ' sismos acima do seu limiar', {
        body: 'Abra o Monitor Sísmico para ver a lista.', tag: 'sismo-resumo',
        icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', data: {}
      });
    }
    if (fresh.length && !appVisible) {
      const unseen = new Set(await getMeta('unseen', []));
      fresh.forEach((e) => unseen.add(e.id));
      await setMeta('unseen', Array.from(unseen));
      await updateBadge(unseen.size);
    }
    await pruneAlerted();
    return fresh.length;
  }

  root.Sismo = {
    WINDOWS, feedKey, feedUrl, normalizeFeature, dedupe, parseGeoJSON, fetchSnapshot, fetchEventById,
    haversineKm, fmtMag, fmtKm, fmtDate, eventSummary, extractEventId, safeUsgsUrl,
    get, getAll, put, getMeta, setMeta, getSettings, claimEvent, isAlertable,
    showEventNotification, updateBadge, clearUnseen, checkAlerts
  };
})(typeof self !== 'undefined' ? self : globalThis);
