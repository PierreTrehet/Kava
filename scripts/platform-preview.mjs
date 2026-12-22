// Explicit local preview. The only bridge operations are the fixed, read-only
// checks in platform-engine.mjs. Never mount this server in a deployed app.
import { preview } from 'vite';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { inspectDirectory, inspectSamples } from './platform-engine.mjs';

const port = Number(process.env.KAVA_PREVIEW_PORT || 4372);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error('Invalid port');
const host = '127.0.0.1:' + port;
const folder = resolve(import.meta.dirname, '../target/kava-platform-preview');
const html = (await readFile(resolve(folder, 'index.html'), 'utf8')).replace(
  '<head>',
  '<head><meta name="kava-platform-preview" content="local">'
);
const tasks = new Map();
const operations = new Map([
  ['/__kava/check', () => inspectDirectory(true)],
  ['/__kava/offline', () => inspectDirectory(false)],
  ['/__kava/samples', inspectSamples]
]);
const plugin = {
  name: 'kava-local-platforms',
  configurePreviewServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.headers.host !== host || req.socket.remoteAddress !== '127.0.0.1')
        return res.writeHead(403).end();
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Cache-Control', 'no-store');
      if (
        req.method === 'GET' &&
        ['/', '/index.html'].includes(req.url.split('?')[0])
      ) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(html);
      }
      if (!req.url.startsWith('/__kava/')) return next();
      const operation = operations.get(req.url);
      if (
        !operation ||
        req.method !== 'POST' ||
        req.headers.origin !== 'http://' + host ||
        req.headers['x-kava-check'] !== 'local' ||
        req.headers['transfer-encoding'] ||
        Number(req.headers['content-length'] || 0) !== 0
      )
        return res.writeHead(403).end();
      if (!tasks.has(req.url)) {
        const task = operation().finally(() => tasks.delete(req.url));
        tasks.set(req.url, task);
      }
      tasks
        .get(req.url)
        .then((value) => {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(value));
        })
        .catch(() => res.writeHead(503).end());
    });
  }
};
const server = await preview({
  configFile: false,
  plugins: [plugin],
  build: { outDir: folder },
  preview: { port, host: '127.0.0.1', strictPort: true, cors: false }
});
server.printUrls();
