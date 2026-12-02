/* Recursos PWA: service worker, atualização, instalação, alertas, push, wake lock, sync. */
(function () {
  'use strict';
  const S = self.Sismo, App = self.SismoApp, cfg = self.SISMO_CONFIG;
  const $ = (id) => document.getElementById(id);
  let registration = null;

  /* ---------- Service worker e atualização controlada ---------- */
  async function initServiceWorker() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) {
      $('sync-status').textContent = 'Sem Service Worker: é preciso HTTPS (ou localhost) e um navegador compatível.';
      return;
    }
    let reloadRequested = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloadRequested) location.reload();
    });
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'OPEN_EVENT') App.openById(e.data.id);
      if (e.data && e.data.type === 'DATA_UPDATED') App.refresh();
    });
    await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    registration = await navigator.serviceWorker.ready;

    const offerUpdate = () => { $('update-bar').hidden = !registration.waiting; };
    offerUpdate();
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) offerUpdate();
      });
    });
    $('apply-update').addEventListener('click', () => {
      if (!registration.waiting) return;
      reloadRequested = true;
      registration.waiting.postMessage({ type: 'SKIP_WAITING' });
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) registration.update().catch(() => {});
    });
    setInterval(() => registration.update().catch(() => {}), 60 * 60000);
  }

  /* ---------- Instalação ---------- */
  function initInstall() {
    let promptEvent = null;
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    const dismissedRecently = () => {
      try { return Date.now() - Number(localStorage.getItem('installDismissed') || 0) < 7 * 864e5; }
      catch (e) { return false; }
    };
    $('install-status').textContent = standalone ? 'Executando como aplicativo instalado.' :
      'Se o botão não aparecer, use o menu do navegador → "Instalar app" ou "Adicionar à tela inicial" (no iOS: Compartilhar → Adicionar à Tela de Início).';
    const hide = () => { $('install-bar').hidden = true; $('install-settings').hidden = true; promptEvent = null; };

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      promptEvent = e;
      $('install-settings').hidden = false;
      $('install-bar').hidden = dismissedRecently();
    });
    const install = async () => {
      if (!promptEvent) return;
      const e = promptEvent;
      hide();                       // o evento só pode ser usado uma vez
      await e.prompt();
      await e.userChoice;
    };
    $('install').addEventListener('click', install);
    $('install-settings').addEventListener('click', install);
    $('install-dismiss').addEventListener('click', () => {
      $('install-bar').hidden = true;
      try { localStorage.setItem('installDismissed', String(Date.now())); } catch (e) { /* opcional */ }
    });
    window.addEventListener('appinstalled', async () => {
      hide();
      $('install-status').textContent = 'Aplicativo instalado.';
      App.toast('Monitor Sísmico instalado.');
      await initBackgroundSync();
    });
  }

  /* ---------- Alertas locais ---------- */
  const notificationsSupported = () => 'Notification' in window && 'serviceWorker' in navigator;

  async function renderAlerts() {
    const s = await S.getSettings();
    const button = $('alerts-toggle');
    $('alert-mag').value = String(s.alertMinMag);
    if (!notificationsSupported()) {
      button.disabled = true;
      $('alerts-status').textContent = 'Este navegador não suporta notificações aqui (no iOS, instale o app primeiro).';
      return;
    }
    const on = s.alerts && Notification.permission === 'granted';
    button.textContent = on ? 'Desativar notificações' : 'Ativar notificações';
    button.classList.toggle('primary', !on);
    $('alerts-status').textContent = Notification.permission === 'denied' ?
      'Notificações bloqueadas. Libere nas configurações do site.' :
      on ? 'Ativas para terremotos M ≥ ' + S.fmtMag(s.alertMinMag) + '.' : 'Desativadas.';
  }

  /* Marca o que já existe como visto, para alertar só o que surgir depois. */
  async function seedSeen(minMag) {
    try {
      const snap = await S.fetchSnapshot(S.feedKey(minMag, 'day'));
      for (const ev of snap.events) if (ev.mag !== null && ev.mag >= minMag) await S.claimEvent(ev);
    } catch (e) { /* offline: o filtro por horário de ativação continua valendo */ }
  }

  async function toggleAlerts() {
    const s = await S.getSettings();
    if (s.alerts && Notification.permission === 'granted') {
      await S.setMeta('settings', Object.assign(s, { alerts: false }));
      await unsubscribePush();
      await S.clearUnseen();
    } else {
      const permission = await Notification.requestPermission();   // só após o clique
      if (permission === 'granted') {
        await seedSeen(s.alertMinMag);
        await S.setMeta('settings', Object.assign(s, { alerts: true, alertsSince: Date.now() }));
        await initBackgroundSync();
      }
    }
    await renderAlerts();
    await renderPush();
  }

  async function changeAlertMag(value) {
    const s = await S.getSettings();
    const minMag = Number(value);
    if (s.alerts) await seedSeen(minMag);
    await S.setMeta('settings', Object.assign(s, { alertMinMag: minMag, alertsSince: Date.now() }));
    const sub = await currentSubscription();
    if (sub) await sendSubscription(sub, minMag).catch(() => App.toast('Servidor de push não atualizou o filtro.'));
    await renderAlerts();
  }

  let checking = false, lastCheck = 0;
  async function checkAlerts() {
    if (checking || !registration || Date.now() - lastCheck < 150000) return;
    checking = true;
    lastCheck = Date.now();
    try { await S.checkAlerts({ registration, appVisible: !document.hidden }); }
    catch (e) { /* sem rede: tenta no próximo ciclo */ }
    finally { checking = false; }
  }

  /* ---------- Web Push (opcional) ---------- */
  const pushConfigured = () => Boolean(cfg.pushServerUrl && cfg.vapidPublicKey);
  const server = (path) => cfg.pushServerUrl.replace(/\/$/, '') + path;
  const currentSubscription = async () =>
    registration && registration.pushManager ? registration.pushManager.getSubscription() : null;

  function keyBytes(base64url) {
    const b64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(b64 + '='.repeat((4 - b64.length % 4) % 4)), (c) => c.charCodeAt(0));
  }

  async function sendSubscription(subscription, minMag) {
    const res = await fetch(server('/subscribe'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription, minMag })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
  }

  async function unsubscribePush() {
    const sub = await currentSubscription();
    if (!sub) return;
    if (pushConfigured()) {
      await fetch(server('/unsubscribe'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint })
      }).catch(() => {});
    }
    await sub.unsubscribe();
  }

  async function renderPush() {
    const button = $('push-toggle');
    const status = $('push-status');
    const supported = 'PushManager' in window && registration;
    button.disabled = !supported || !pushConfigured();
    if (!pushConfigured()) { status.textContent = 'Web Push não configurado nesta hospedagem (requer servidor com chaves VAPID).'; return; }
    if (!supported) { status.textContent = 'Web Push não suportado neste contexto.'; return; }
    const sub = await currentSubscription();
    button.textContent = sub ? 'Desativar Web Push' : 'Ativar Web Push';
    status.textContent = sub ? 'Inscrito: o servidor pode avisar com o app fechado.' : 'Não inscrito.';
  }

  async function togglePush() {
    try {
      if (await currentSubscription()) await unsubscribePush();
      else {
        let s = await S.getSettings();
        if (!s.alerts || Notification.permission !== 'granted') await toggleAlerts();
        s = await S.getSettings();
        if (!s.alerts) return;
        const sub = await registration.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: keyBytes(cfg.vapidPublicKey)
        });
        try { await sendSubscription(sub, s.alertMinMag); }
        catch (e) { await sub.unsubscribe(); throw e; }
      }
    } catch (e) { App.toast('Não foi possível alterar o Web Push.'); }
    await renderPush();
  }

  /* ---------- Wake Lock ---------- */
  function initWakeLock() {
    const box = $('wake'), status = $('wake-status');
    let lock = null;
    if (!('wakeLock' in navigator)) {
      box.disabled = true;
      status.textContent = 'Screen Wake Lock não suportado neste navegador.';
      return;
    }
    const acquire = async () => {
      if (!box.checked || document.hidden || (lock && !lock.released)) return;
      try {
        lock = await navigator.wakeLock.request('screen');
        status.textContent = 'Tela será mantida acesa enquanto o app estiver visível.';
        lock.addEventListener('release', () => {
          status.textContent = box.checked ? 'Suspenso; volta quando o app ficar visível.' : '';
        });
        if (!box.checked) await lock.release();
      } catch (e) {
        box.checked = false;
        status.textContent = 'O sistema recusou (economia de bateria, por exemplo).';
      }
    };
    box.addEventListener('change', async () => {
      if (box.checked) await acquire();
      else if (lock) { await lock.release(); lock = null; status.textContent = ''; }
    });
    document.addEventListener('visibilitychange', acquire);
  }

  /* ---------- Background Sync ---------- */
  async function initBackgroundSync() {
    const status = $('sync-status');
    if (!registration) return;
    if (!('periodicSync' in registration)) {
      status.textContent = 'Sincronização periódica não suportada. Com o app aberto, há atualização a cada 3 minutos e botão manual.';
      return;
    }
    try {
      const permission = await navigator.permissions.query({ name: 'periodic-background-sync' });
      if (permission.state !== 'granted') throw new Error('sem permissão');
      await registration.periodicSync.register('quake-check', { minInterval: 15 * 60000 });
      status.textContent = 'Sincronização periódica registrada. O Chrome decide quando executar (pode levar horas).';
    } catch (e) {
      status.textContent = 'Sincronização periódica não liberada (o Chrome exige app instalado e engajamento).';
    }
  }

  window.addEventListener('sismo:fetch-failed', () => {
    if (registration && 'sync' in registration) registration.sync.register('refresh-quakes').catch(() => {});
  });
  window.addEventListener('sismo:refreshed', checkAlerts);
  window.addEventListener('sismo:background-tick', checkAlerts);

  async function start() {
    initInstall();
    initWakeLock();
    $('alerts-toggle').addEventListener('click', () => toggleAlerts().catch(() => App.toast('Falha ao alterar alertas.')));
    $('alert-mag').addEventListener('change', (e) => changeAlertMag(e.target.value).catch(() => App.toast('Falha ao salvar.')));
    $('push-toggle').addEventListener('click', togglePush);
    await renderAlerts().catch(() => {});
    try { await initServiceWorker(); } catch (e) { $('sync-status').textContent = 'Falha ao registrar o Service Worker.'; }
    await renderPush().catch(() => {});
    await initBackgroundSync();
    await checkAlerts();
  }
  start();
})();
