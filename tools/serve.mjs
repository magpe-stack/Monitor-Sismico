// Servidor estático local (localhost conta como contexto seguro). Uso: node tools/serve.mjs [porta]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/manifest+json', '.png': 'image/png' };
const port = Number(process.argv[2]) || 8080;

createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = resolve(root, '.' + path);
    // Só os arquivos do PWA são públicos; server/ (e suas inscrições) não.
    const rel = file.slice(resolve(root).length + 1).split(sep).join('/');
    if (!/^(index\.html|styles\.css|config\.js|sw\.js|manifest\.json|js\/[\w-]+\.js|icons\/[\w-]+\.png)$/.test(rel)) throw new Error('fora');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)], 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404); res.end('Não encontrado');
  }
}).listen(port, '127.0.0.1', () => console.log('http://localhost:' + port));
