/* Interface: dados, filtros, lista, mapa, detalhes, localização. */
(function () {
  'use strict';
  const S = self.Sismo;
  const $ = (id) => document.getElementById(id);
  const POLL_MS = 3 * 60 * 1000;     // os feeds mudam a cada minuto; consultamos a cada 3
  const STALE_MS = 10 * 60 * 1000;
  const PAGE = 50;

  const state = {
    window: 'day', minMag: 2.5, sort: 'time', radius: 0, search: '',
    snapshot: null, wantedKey: '2.5_day', error: null, position: null,
    shown: PAGE, selected: null, lastAttempt: 0, newSince: 0, view: 'list'
  };
  let map = null, layer = null, tileProblem = false, requestSeq = 0, toastTimer = 0;
  const markers = new Map();

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
  }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
    node.append(...children.filter((c) => c !== null && c !== undefined));
    return node;
  }

  const color = (m) => (m === null || m < 2.5 ? '#60a5fa' : m < 4.5 ? '#facc15' : m < 6 ? '#fb923c' : '#ef4444');
  const distance = (ev) => (state.position ?
    S.haversineKm(state.position.lat, state.position.lon, ev.lat, ev.lon) : null);

  /* ---------- Dados ---------- */
  async function loadCached(key) {
    const exact = await S.get('snapshots', key);
    if (exact) return exact;
    const all = await S.getAll('snapshots');
    return all.sort((a, b) => b.fetchedAt - a.fetchedAt)[0] || null;
  }

  async function refresh() {
    const seq = ++requestSeq;
    const key = S.feedKey(state.minMag, state.window);
    state.wantedKey = key;
    state.lastAttempt = Date.now();
    $('refresh').disabled = true;
    try {
      await S.setMeta('lastFeedKey', key).catch(() => {});
      const snap = await S.fetchSnapshot(key);
      if (seq !== requestSeq) return;
      state.snapshot = snap;
      state.error = null;
      await S.put('snapshots', snap).catch(() => toast('Não foi possível salvar o snapshot offline.'));
    } catch (e) {
      if (seq !== requestSeq) return;
      state.error = navigator.onLine === false ? 'Sem conexão.' : 'Falha ao consultar o USGS.';
      state.snapshot = await loadCached(key).catch(() => null);
      window.dispatchEvent(new CustomEvent('sismo:fetch-failed'));
    } finally {
      if (seq === requestSeq) $('refresh').disabled = false;
    }
    render();
    window.dispatchEvent(new CustomEvent('sismo:refreshed'));
  }

  function filtered() {
    const snap = state.snapshot;
    if (!snap) return [];
    // A janela é medida a partir da geração do snapshot, para ele continuar legível offline.
    const since = snap.generated - S.WINDOWS[state.window];
    const q = state.search.trim().toLocaleLowerCase('pt-BR');
    const list = snap.events.filter((ev) =>
      ev.time >= since &&
      (state.minMag <= 0 || (ev.mag !== null && ev.mag >= state.minMag)) &&
      (!q || (ev.place || '').toLocaleLowerCase('pt-BR').includes(q)) &&
      (!state.radius || !state.position || distance(ev) <= state.radius));
    if (state.sort === 'mag') list.sort((a, b) => (b.mag ?? -99) - (a.mag ?? -99) || b.time - a.time);
    else if (state.sort === 'dist' && state.position) list.sort((a, b) => distance(a) - distance(b));
    else list.sort((a, b) => b.time - a.time);
    return list;
  }

  /* ---------- Renderização ---------- */
  function renderStatus() {
    const snap = state.snapshot;
    const banner = $('banner');
    $('updated').textContent = snap ? 'Coletado em ' + S.fmtDate(snap.fetchedAt) + ' · USGS' : 'Sem dados';
    $('source-url').textContent = snap ? 'Feed exibido: ' + snap.url + ' (gerado em ' + S.fmtDate(snap.generated) + ')' : '';
    const notes = [];
    if (state.error) {
      notes.push(state.error + (snap ?
        ' DADOS SALVOS, possivelmente desatualizados: coletados em ' + S.fmtDate(snap.fetchedAt) + '.' :
        ' Não há snapshot salvo neste dispositivo; nada é exibido.'));
    } else if (snap && Date.now() - snap.fetchedAt > STALE_MS) {
      notes.push('Dados desatualizados: coletados em ' + S.fmtDate(snap.fetchedAt) + '.');
    }
    if (snap && snap.key !== state.wantedKey) {
      notes.push('Não há cópia salva para este filtro; mostrando o feed ' + snap.key + ', que pode ter cobertura diferente.');
    }
    banner.textContent = notes.join(' ');
    banner.hidden = !notes.length;
  }

  function renderList(events) {
    const items = events.slice(0, state.shown).map((ev) => {
      const d = distance(ev);
      const badge = el('span', { class: 'mag' }, S.fmtMag(ev.mag));
      badge.style.background = color(ev.mag);
      const title = el('strong', {}, ev.place || 'Local não informado');
      const info = el('span', {}, title,
        state.newSince && ev.time > state.newSince ? el('span', { class: 'tag' }, 'novo') : null,
        ev.type && ev.type !== 'earthquake' ? el('span', { class: 'tag' }, ev.type) : null,
        el('br'),
        el('span', { class: 'muted' }, S.fmtDate(ev.time) + ' · prof. ' + S.fmtKm(ev.depth) +
          (d === null ? '' : ' · a ' + Math.round(d).toLocaleString('pt-BR') + ' km de você')));
      const button = el('button', { type: 'button', class: 'item' }, badge, info);
      button.addEventListener('click', () => openDetail(ev));
      return el('li', {}, button);
    });
    $('list').replaceChildren(...items);
    $('count').textContent = state.snapshot ?
      (events.length ? events.length.toLocaleString('pt-BR') + ' evento(s) com os filtros atuais.' :
        'Nenhum evento no feed com os filtros atuais.') : '';
    $('more').hidden = events.length <= state.shown;
  }

  function initMap() {
    if (map || !self.L) return;
    map = L.map('map', { renderer: L.canvas({ tolerance: 10 }), worldCopyJump: true, minZoom: 1 }).setView([0, -30], 2);
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · sismos: USGS'
    }).addTo(map);
    tiles.on('tileerror', () => { tileProblem = true; mapNote(); });
    tiles.on('tileload', () => { tileProblem = false; mapNote(); });
    L.control.scale({ imperial: false }).addTo(map);
    layer = L.layerGroup().addTo(map);
  }

  function mapNote() {
    const note = $('map-note');
    note.hidden = Boolean(self.L) && !tileProblem && navigator.onLine !== false;
    note.textContent = !self.L ? 'Mapa indisponível (biblioteca não carregada). Use a lista.' :
      'Mapa de fundo indisponível ou incompleto sem rede. Os epicentros continuam nas coordenadas reais.';
  }

  function renderMap(events) {
    mapNote();
    if (!map) return;
    layer.clearLayers();
    markers.clear();
    // Desenha os maiores por último, para ficarem por cima.
    [...events].sort((a, b) => (a.mag ?? -99) - (b.mag ?? -99)).forEach((ev) => {
      const m = L.circleMarker([ev.lat, ev.lon], {
        radius: 4 + Math.max(0, ev.mag ?? 0) * 1.6,
        color: '#08111f', weight: 1, fillColor: color(ev.mag), fillOpacity: 0.85
      }).on('click', () => openDetail(ev)).addTo(layer);
      markers.set(ev.id, m);
    });
    if (state.position) {
      L.circleMarker([state.position.lat, state.position.lon], {
        radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1
      }).bindTooltip('Você').addTo(layer);
    }
  }

  function render() {
    renderStatus();
    const events = filtered();
    renderList(events);
    if (state.view === 'map') renderMap(events);
  }

  function showView(name) {
    state.view = name;
    for (const v of ['list', 'map', 'sensor', 'settings']) $('view-' + v).hidden = v !== name;
    $('filters').hidden = name !== 'list' && name !== 'map';
    document.querySelectorAll('.tabs button').forEach((b) => {
      if (b.dataset.view === name) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    if (name === 'map') {
      initMap();
      if (map) requestAnimationFrame(() => map.invalidateSize());
      renderMap(filtered());
    }
  }

  /* ---------- Detalhes e compartilhamento ---------- */
  function openDetail(ev) {
    state.selected = ev;
    const d = distance(ev);
    const statusText = ev.status === 'reviewed' ? 'Revisado por analista' :
      ev.status === 'automatic' ? 'Automático (pode mudar)' : ev.status || 'Não informado';
    const tsunami = ev.tsunami === 1 ?
      'Sinalizado pelo USGS (grande evento em região oceânica). NÃO confirma tsunami: consulte tsunami.gov e a Defesa Civil.' :
      ev.tsunami === 0 ? 'Sem sinalização no feed. Isso não garante ausência de risco.' : 'Não informado';
    const rows = [
      ['Magnitude', S.fmtMag(ev.mag) + (ev.magType ? ' (' + ev.magType + ')' : '')],
      ['Profundidade', S.fmtKm(ev.depth)],
      ['Epicentro', ev.place || 'Não informado'],
      ['Coordenadas', ev.lat.toFixed(4) + ', ' + ev.lon.toFixed(4)],
      ['Horário local', S.fmtDate(ev.time)],
      ['Horário UTC', S.fmtDate(ev.time, true)],
      ['Distância', d === null ? 'Ative a localização em Ajustes' : '≈ ' + Math.round(d).toLocaleString('pt-BR') + ' km (superfície)'],
      ['Tsunami', tsunami],
      ['Revisão', statusText + (ev.updated ? ' · atualizado em ' + S.fmtDate(ev.updated) : '')],
      ['Tipo', ev.type || 'Não informado'],
      ['Alerta PAGER', ev.alert || 'Não informado'],
      ['Relatos "senti"', ev.felt === null ? 'Não informado' : String(ev.felt)],
      ['ID', ev.id]
    ];
    const dl = el('dl');
    rows.forEach(([k, v]) => dl.append(el('dt', {}, k), el('dd', {}, v)));
    $('detail-body').replaceChildren(
      el('h2', { id: 'detail-title' }, 'M ' + S.fmtMag(ev.mag) + ' · ' + (ev.place || 'Evento sísmico')),
      dl,
      ev.url ? el('p', {}, el('a', { href: ev.url, target: '_blank', rel: 'noopener' }, 'Página oficial do evento no USGS')) : null,
      el('p', { class: 'muted' }, 'Dados do snapshot coletado conforme indicado no topo. Informativo; não é alerta oficial.'));
    if (!$('detail').open) $('detail').showModal();
  }

  async function openById(id) {
    const find = (snap) => snap && snap.events.find((e) => e.ids.includes(id));
    let ev = find(state.snapshot);
    try {
      if (!ev) ev = await S.fetchEventById(id);
    } catch (e) {
      ev = (await S.getAll('snapshots')).map(find).find(Boolean);
    }
    if (ev) openDetail(ev);
    else toast('Evento não encontrado ou indisponível sem conexão.');
  }

  async function share() {
    const ev = state.selected;
    if (!ev) return;
    const data = {
      title: 'Boletim sísmico M ' + S.fmtMag(ev.mag),
      text: S.eventSummary(ev) + '\nFonte: USGS. Informativo; não é alerta oficial.'
    };
    if (ev.url) data.url = ev.url;
    const full = data.text + (ev.url ? '\n' + ev.url : '');
    try {
      if (navigator.share) await navigator.share(data);
      else { await navigator.clipboard.writeText(full); toast('Boletim copiado.'); }
    } catch (e) {
      if (e.name !== 'AbortError') toast('Não foi possível compartilhar.');
    }
  }

  /* ---------- Localização ---------- */
  function locate() {
    if (!navigator.geolocation) { $('locate-status').textContent = 'Geolocalização não suportada.'; return; }
    $('locate-status').textContent = 'Obtendo posição…';
    navigator.geolocation.getCurrentPosition((pos) => {
      state.position = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      $('locate-status').textContent = 'Localização ativa (precisão ≈ ' + Math.round(pos.coords.accuracy) + ' m).';
      render();
    }, (err) => {
      $('locate-status').textContent = err.code === 1 ?
        'Permissão negada. Libere nas configurações do site para usar proximidade.' : 'Não foi possível obter a posição.';
      if (!state.position) { state.sort = 'time'; state.radius = 0; syncControls(); render(); }
    }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 5 * 60000 });
  }

  function syncControls() {
    $('f-window').value = state.window;
    $('f-mag').value = String(state.minMag);
    $('f-sort').value = state.sort;
    $('f-radius').value = String(state.radius);
  }

  function bind() {
    const onFilter = (id, apply, refetch) => $(id).addEventListener('change', (e) => {
      apply(e.target.value);
      state.shown = PAGE;
      if ((state.sort === 'dist' || state.radius) && !state.position) locate();
      if (refetch) {
        if (state.window === 'month' && state.minMag < 2.5) toast('30 dias com magnitudes baixas baixa vários MB.');
        refresh();
      } else render();
    });
    onFilter('f-window', (v) => { state.window = v; }, true);
    onFilter('f-mag', (v) => { state.minMag = Number(v); }, true);
    onFilter('f-sort', (v) => { state.sort = v; }, false);
    onFilter('f-radius', (v) => { state.radius = Number(v); }, false);
    $('f-search').addEventListener('input', (e) => { state.search = e.target.value; state.shown = PAGE; render(); });
    $('refresh').addEventListener('click', () => {
      if (Date.now() - state.lastAttempt < 30000 && !state.error) toast('Dados consultados há instantes. Aguarde 30 s.');
      else refresh();
    });
    $('more').addEventListener('click', () => { state.shown += PAGE; render(); });
    document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
    $('locate').addEventListener('click', locate);
    $('detail-close').addEventListener('click', () => $('detail').close());
    $('detail-share').addEventListener('click', share);
    $('detail-map').addEventListener('click', () => {
      const ev = state.selected;
      $('detail').close();
      showView('map');
      if (map && ev) {
        requestAnimationFrame(() => {
          map.setView([ev.lat, ev.lon], 6);
          if (!markers.has(ev.id)) L.circleMarker([ev.lat, ev.lon], { radius: 10, color: color(ev.mag) }).addTo(layer);
        });
      }
    });
    window.addEventListener('online', refresh);
    window.addEventListener('offline', () => { state.error = 'Sem conexão.'; render(); });
  }

  async function markOpened() {
    await S.setMeta('lastOpened', Date.now());
    await S.clearUnseen();
  }

  async function start() {
    const params = new URLSearchParams(location.search);
    if (params.get('atalho') === 'maiores') Object.assign(state, { window: 'week', minMag: 4.5, sort: 'mag' });
    const shared = params.get('evento') ||
      S.extractEventId([params.get('url'), params.get('text'), params.get('title')].join(' '));
    const sharedSomething = params.has('url') || params.has('text');
    if (params.toString()) history.replaceState(null, '', location.pathname);
    syncControls();
    bind();
    try {
      state.newSince = await S.getMeta('lastOpened', 0);
      await markOpened();
      state.wantedKey = S.feedKey(state.minMag, state.window);
      state.snapshot = await loadCached(state.wantedKey);   // mostra o salvo enquanto busca
      if (state.snapshot) render();
    } catch (e) { toast('Armazenamento local indisponível; sem modo offline.'); }
    await refresh();
    if (shared) await openById(shared);
    else if (sharedSomething) toast('O conteúdo compartilhado não contém link de evento do USGS.');

    setInterval(() => {
      renderStatus();
      if (!document.hidden && Date.now() - state.lastAttempt >= POLL_MS) refresh();
      else if (document.hidden) window.dispatchEvent(new CustomEvent('sismo:background-tick'));
    }, 30000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { S.setMeta('lastOpened', Date.now()).catch(() => {}); return; }
      S.clearUnseen().catch(() => {});
      if (Date.now() - state.lastAttempt >= 60000) refresh(); else renderStatus();
    });
  }

  self.SismoApp = { toast, openById, refresh };
  start();
})();
