/* Processamento do sinal do acelerômetro. Sem DOM, para poder ser testado isoladamente. */
(function (root) {
  'use strict';

  const CALIBRATION_S = 10;     // aparelho parado, para medir o ruído do próprio sensor
  const SETTLE_S = 2;           // descarta a acomodação inicial do filtro
  const MAX_NOISE = 0.15;       // m/s² RMS; acima disso o aparelho não está parado
  const MIN_THRESHOLD = 0.05;   // m/s²
  const PRE_S = 5, QUIET_S = 3, MAX_RECORD_S = 60;

  function createDetector(options) {
    const factor = (options && options.factor) || 6;
    let last, hp, prev, phase, startT, sum, count, noise, threshold, buffer, record, quietSince;

    function reset() {
      last = null; hp = [0, 0, 0]; prev = null; phase = 'settling'; startT = null;
      sum = 0; count = 0; noise = null; threshold = null; buffer = []; record = null; quietSince = null;
    }
    reset();

    function finish() {
      const done = record;
      record = null;
      done.duration = done.samples[done.samples.length - 1].t - done.triggerT;
      return done;
    }

    /* t em segundos; x, y, z em m/s² (com gravidade). */
    function push(t, x, y, z) {
      // Lacuna (app suspenso): o filtro e a calibração deixam de valer.
      let gapRecord = null;
      if (last !== null && (t - last > 0.5 || t < last)) {
        if (record) gapRecord = finish();
        reset();
      }
      if (last === null) {
        last = t; prev = [x, y, z]; startT = t;
        return { phase, value: 0, finished: gapRecord };
      }
      const dt = t - last;
      last = t;
      // Passa-altas de 1ª ordem (corte 0,5 Hz): remove gravidade e inclinação lenta.
      const rc = 1 / (2 * Math.PI * 0.5);
      const a = rc / (rc + dt);
      const input = [x, y, z];
      hp = hp.map((v, i) => a * (v + input[i] - prev[i]));
      prev = input;
      const value = Math.hypot(hp[0], hp[1], hp[2]);
      const sample = { t, x: hp[0], y: hp[1], z: hp[2], value };
      let finished = gapRecord;

      if (phase === 'settling') {
        if (t - startT >= SETTLE_S) { phase = 'calibrating'; startT = t; }
      } else if (phase === 'calibrating') {
        sum += value * value; count++;
        if (t - startT >= CALIBRATION_S) {
          const rms = Math.sqrt(sum / count);
          if (rms > MAX_NOISE) { sum = 0; count = 0; startT = t; }   // recomeça
          else { noise = rms; threshold = Math.max(MIN_THRESHOLD, factor * rms); phase = 'listening'; }
        }
      } else {
        buffer.push(sample);
        while (buffer.length && t - buffer[0].t > PRE_S) buffer.shift();
        // Média curta (0,5 s) para um pico isolado de sensor não disparar o registro.
        const recent = buffer.filter((s) => t - s.t <= 0.5);
        const sta = Math.sqrt(recent.reduce((n, s) => n + s.value * s.value, 0) / recent.length);
        if (phase === 'listening' && sta > threshold) {
          phase = 'recording'; quietSince = null;
          record = {
            triggerT: t, noise, threshold,
            peak: buffer.reduce((m, s) => Math.max(m, s.value), 0),
            samples: buffer.slice()
          };
        } else if (phase === 'recording') {
          record.samples.push(sample);
          record.peak = Math.max(record.peak, value);
          if (sta > threshold) quietSince = null;
          else if (quietSince === null) quietSince = t;
          if ((quietSince !== null && t - quietSince >= QUIET_S) || t - record.triggerT >= MAX_RECORD_S) {
            finished = finish();
            phase = 'listening';
            buffer = [];
          }
        }
      }
      return { phase, value, noise, threshold, finished };
    }

    return { push, stop: () => (record ? finish() : null) };
  }

  function toCsv(rec) {
    const head = '# Acelerometro do celular; filtro passa-altas 0,5 Hz; m/s2; inicio do disparo ' +
      new Date(rec.at).toISOString() + '\nt_s,x,y,z,modulo\n';
    return head + rec.samples.map((s) =>
      [(s.t - rec.triggerT).toFixed(3), s.x.toFixed(4), s.y.toFixed(4), s.z.toFixed(4), s.value.toFixed(4)].join(',')
    ).join('\n') + '\n';
  }

  root.Sismografo = { createDetector, toCsv };
})(typeof self !== 'undefined' ? self : globalThis);
