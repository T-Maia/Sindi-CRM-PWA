#!/usr/bin/env node
// Local development server (zero dependencies): serves public/ and mirrors
// the Cloudflare Pages Function proxy at /api/prefeitura/*.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { proxyPrefeitura } from '../functions/_lib/prefeitura-proxy.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 8788);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/prefeitura/')) {
      const segments = url.pathname.slice('/api/prefeitura/'.length).split('/').filter(Boolean);
      const request = new Request(url.toString(), { method: req.method, headers: req.headers });
      const out = await proxyPrefeitura(request, segments);
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(Buffer.from(await out.arrayBuffer()));
      return;
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.resolve(PUBLIC, '.' + rel);
    if (!file.startsWith(PUBLIC + path.sep) && file !== PUBLIC) { res.writeHead(403); res.end('Forbidden'); return; }
    let alvo = file;
    if (!fs.existsSync(alvo) || fs.statSync(alvo).isDirectory()) alvo = path.join(PUBLIC, 'index.html');
    const data = fs.readFileSync(alvo);
    const ext = path.extname(alvo);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': alvo.endsWith('sw.js') ? 'no-cache' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    res.end(data);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Erro local: ' + e.message);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`SindiCRM PWA em http://127.0.0.1:${PORT}`);
});
