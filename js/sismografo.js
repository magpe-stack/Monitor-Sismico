/* Aba "Sensor": leitura real do acelerômetro (DeviceMotion). Nada é gerado artificialmente. */
(function () {
  'use strict';
  const S = self.Sismo, G = self.Sismografo, App = self.SismoApp;
  const $ = (id) => document.getElementById(id);
  const SPAN_S = 20, MAX_SAVED = 10;
  let detector = null, running = false, trace = [], frame = 0, noData = 0, rateTimes = [];

  const fmt = (v, d) => v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
  const say = (text) => { if ($('s-status').textContent !== text) $('s-status').textContent = text; };

  function onMotion(e) {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x === null || a.y === null || a.z === null) return;
    clearTimeout(noData);
    const t = e.timeStamp / 1000;
    const out = detector.push(t, a.x, a.y, a.z);
    rateTimes.push(t);
    while (rateTimes.length && t - rateTimes[0] > 2) rateTimes.shift();
    trace.push({ t, value: out.value });
    while (trace.length && (t - trace[0].t > SPAN_S || trace[0].t > t)) trace.shift();
    if (out.finished) save(out.finished, t);
    $('s-now').textContent = fmt(out.value, 3);
    $('s-peak').textContent = fmt(trace.reduce((m, s) => Math.max(m, s.value), 0), 3);
    if (rateTimes.length > 10) $('s-rate').textContent = Math.round((rateTimes.length - 1) / (t - rateTimes[0])) + ' Hz';
    say(out.phase === 'listening' ? 'Monitorando. Registra acima de ' + fmt(out.threshold, 3) + ' m/s² (ruído medido: ' + fmt(out.noise, 4) + ').' :
      out.phase === 'recording' ? 'Vibração detectada: registrando…' :
        'Calibrando: deixe o celular imóvel sobre uma superfície firme.');
    if (!frame) frame = requestAnimationFrame(() => draw(out.threshold));
  }

  function draw(threshold) {
    frame = 0;
    const canvas = $('s-canvas');
    if (!canvas.clientWidth) return;
    const ratio = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * ratio; canvas.height = h * ratio;
    const c = canvas.getContext('2d');
    c.scale(ratio, ratio);
    const top = Math.max(0.1, (threshold || 0) * 1.5, ...trace.map((s) => s.value));
    const end = trace.length ? trace[trace.length - 1].t : 0;
    const y = (v) => h - 4 - (v / top) * (h - 20);
    if (threshold) {
      c.strokeStyle = '#fb923c'; c.setLineDash([6, 4]);
      c.beginPath(); c.moveTo(0, y(threshold)); c.lineTo(w, y(threshold)); c.stroke(); c.setLineDash([]);
    }
    c.strokeStyle = '#38bdf8'; c.lineWidth = 1.5; c.beginPath();
    trace.forEach((s, i) => {
      const x = w - ((end - s.t) / SPAN_S) * w;
      if (i) c.lineTo(x, y(s.value)); else c.moveTo(x, y(s.value));
    });
    c.stroke();
    c.fillStyle = '#9fb0d0'; c.font = '12px system-ui';
    c.fillText('escala: ' + fmt(top, 2) + ' m/s² · últimos ' + SPAN_S + ' s', 6, 13);
  }

  async function save(rec, nowT) {
    rec.at = Date.now() - Math.max(0, nowT - rec.triggerT) * 1000;
    try {
      const list = await S.getMeta('sensorRecords', []);
      list.unshift(rec);
      await S.setMeta('sensorRecords', list.slice(0, MAX_SAVED));
      await renderRecords();
    } catch (e) { App.toast('Não foi possível salvar o registro.'); }
  }

  async function exportRecord(rec) {
    const name = 'vibracao-' + new Date(rec.at).toISOString().replace(/[:.]/g, '-') + '.csv';
    const file = new File([G.toCsv(rec)], name, { type: 'text/csv' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Registro de vibração' });
        return;
      }
    } catch (e) {
      if (e.name === 'AbortError') return;   // usuário fechou o menu
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  async function renderRecords() {
    const list = await S.getMeta('sensorRecords', []);
    $('s-empty').hidden = list.length > 0;
    $('s-clear').hidden = !list.length;
    $('s-records').replaceChildren(...list.map((rec) => {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'item';
      button.textContent = S.fmtDate(rec.at) + ' · pico ' + fmt(rec.peak, 3) + ' m/s² (' +
        fmt(rec.peak / 9.80665 * 100, 2) + '% g) · ' + fmt(rec.duration, 0) + ' s · exportar CSV';
      button.addEventListener('click', () => exportRecord(rec));
      li.append(button);
      return li;
    }));
  }

  function stop(message) {
    if (!running) return;
    running = false;
    clearTimeout(noData);
    window.removeEventListener('devicemotion', onMotion);
    const pending = detector.stop();
    if (pending) save(pending, performance.now() / 1000);
    $('s-toggle').textContent = 'Iniciar medição';
    $('s-sensitivity').disabled = false;
    setWake(false);
    say(message || 'Medição parada.');
  }

  function setWake(on) {
    const box = $('wake');
    if (box.disabled || box.checked === on) return;
    box.checked = on;
    box.dispatchEvent(new Event('change'));
  }

  async function start() {
    if (!('DeviceMotionEvent' in window) || !window.isSecureContext) {
      say('Sensor indisponível: é preciso um aparelho com acelerômetro e acesso via HTTPS ou localhost.');
      return;
    }
    try {
      // iOS exige permissão pedida a partir de um toque.
      if (typeof DeviceMotionEvent.requestPermission === 'function' &&
          await DeviceMotionEvent.requestPermission() !== 'granted') {
        say('Permissão do sensor de movimento negada.');
        return;
      }
    } catch (e) { say('Não foi possível pedir acesso ao sensor.'); return; }
    detector = G.createDetector({ factor: Number($('s-sensitivity').value) });
    trace = []; rateTimes = []; running = true;
    $('s-toggle').textContent = 'Parar medição';
    $('s-sensitivity').disabled = true;
    say('Aguardando o sensor…');
    window.addEventListener('devicemotion', onMotion);
    noData = setTimeout(() => stop('O sensor não enviou leituras. O aparelho pode não ter acelerômetro (comum em computadores) ou o navegador bloqueou os sensores de movimento.'), 3000);
    setWake(true);
  }

  $('s-toggle').addEventListener('click', () => (running ? stop() : start()));
  $('s-clear').addEventListener('click', async () => {
    if (!confirm('Apagar todos os registros de vibração deste aparelho?')) return;
    await S.setMeta('sensorRecords', []);
    await renderRecords();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop('Medição interrompida porque o app saiu da tela.');
  });
  renderRecords().catch(() => {});
})();
