// Servidor opcional de Web Push. Node 20+. Sem dependências.
// Variáveis: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:voce@dominio),
//            ALLOWED_ORIGIN (origem do PWA), PORT (8787), DATA_FILE.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { sendPush } from './webpush.mjs';
import '../js/core.js';

const S = globalThis.Sismo;
const env = process.env;
for (const name of ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'ALLOWED_ORIGIN']) {
  if (!env[name]) { console.error('Defina ' + name); process.exit(1); }
}
const vapid = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT };
const DATA = env.DATA_FILE || new URL('./data.json', import.meta.url).pathname;
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /^web\.push\.apple\.com$/];

let db = { subs: {}, seen: {} };
try { db = JSON.parse(readFileSync(DATA, 'utf8')); }
catch (e) { if (e.code !== 'ENOENT') throw e; }
const save = () => { writeFileSync(DATA + '.tmp', JSON.stringify(db)); renameSync(DATA + '.tmp', DATA); };

const validEndpoint = (value) => {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch { return false; }
};

createServer((req, res) => {
  const reply = (status) => { res.writeHead(status); res.end(); };
  res.setHeader('Access-Control-Allow-Origin', env.ALLOWED_ORIGIN);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return reply(204);
  if (req.method !== 'POST' || req.headers.origin !== env.ALLOWED_ORIGIN) return reply(403);
  let body = '';
  req.on('data', (chunk) => { body += chunk; if (body.length > 4096) req.destroy(); });
  req.on('end', () => {
    try {
      const data = JSON.parse(body);
      if (req.url === '/unsubscribe') { delete db.subs[data.endpoint]; save(); return reply(204); }
      if (req.url !== '/subscribe') return reply(404);
      const { subscription: sub, minMag } = data;
      if (!validEndpoint(sub?.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth ||
          !(minMag >= 2.5 && minMag <= 10)) return reply(400);
      if (!db.subs[sub.endpoint] && Object.keys(db.subs).length >= 5000) return reply(503);
      db.subs[sub.endpoint] = { endpoint: sub.endpoint, keys: sub.keys, minMag, since: Date.now() };
      save();
      reply(201);
    } catch { reply(400); }
  });
}).listen(Number(env.PORT) || 8787, () => console.log('Servidor de push na porta ' + (env.PORT || 8787)));

let busy = false;
async function poll() {
  if (busy) return;
  busy = true;
  try {
    const snap = await S.fetchSnapshot('2.5_day');
    const now = Date.now();
    const firstRun = Object.keys(db.seen).length === 0;
    for (const ev of snap.events) {
      // Um evento é reenviado apenas a quem ainda não o recebeu (ex.: magnitude revisada para cima).
      const record = ev.ids.map((i) => db.seen[i]).find(Boolean) || { at: now, sent: {} };
      ev.ids.forEach((i) => { db.seen[i] = record; });
      if (firstRun) continue;
      for (const sub of Object.values(db.subs)) {
        const settings = { alertMinMag: sub.minMag, alertsSince: sub.since };
        if (record.sent[sub.endpoint] || !S.isAlertable(ev, settings, now)) continue;
        try {
          const status = await sendPush(sub, JSON.stringify({ event: ev }), vapid);
          if (status >= 200 && status < 300) record.sent[sub.endpoint] = 1;
          else if (status === 404 || status === 410) delete db.subs[sub.endpoint];
          else console.error('Serviço de push respondeu ' + status);
        } catch (e) { console.error('Falha no envio:', e.message); }
      }
    }
    for (const [id, r] of Object.entries(db.seen)) if (now - r.at > 3 * 864e5) delete db.seen[id];
    save();
  } catch (e) {
    console.error('Falha ao consultar o USGS:', e.message);
  } finally { busy = false; }
}
poll();
setInterval(poll, 2 * 60000);
