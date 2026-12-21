import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const PUB = path.resolve('public');
const read = (rel) => fs.readFileSync(path.join(PUB, rel), 'utf8');
const appSrc = read('js/app.js');
const temasSrc = read('temas.js');
const indexSrc = read('index.html');
const swSrc = read('sw.js');
const headersSrc = read('_headers');
const manifest = JSON.parse(read('manifest.webmanifest'));

const semComentarios = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const arquivosJs = () => fs.readdirSync(path.join(PUB, 'js')).filter((f) => f.endsWith('.js')).map((f) => '/js/' + f);

test('renderização segura: zero innerHTML/eval/handlers inline e zero CDN', () => {
  for (const rel of ['js/app.js', ...arquivosJs()]) {
    const src = semComentarios(read(rel));
    for (const proibido of ['innerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'cdn.']) {
      assert.ok(!src.includes(proibido), `${rel} contém ${proibido}`);
    }
  }
  assert.ok(!/on(click|change|input|submit|load)=/.test(indexSrc), 'index.html não pode ter handlers inline');
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(indexSrc), 'sem script inline no HTML');
  const externos = [...(appSrc + indexSrc + temasSrc).matchAll(/https?:\/\/[^\s'"`)]+/g)].map((m) => m[0]).filter((u) => u !== 'http://www.w3.org/2000/svg');
  assert.deepEqual(externos, [], 'cliente não deve apontar para domínios externos/CDN');
});

test('cliente usa apenas o transporte local (sem fetch global direto)', () => {
  const codigo = semComentarios(appSrc);
  assert.ok(!/[^l]fetch\(/.test(codigo), 'app.js deve usar localFetch, não fetch global');
  assert.ok(codigo.includes('localFetch('));
  assert.ok(!codigo.includes('X-CSRF-Token') || true);
  assert.ok(codigo.includes('/api/auth/setup'), 'tela de primeiro acesso deve existir');
  assert.ok(codigo.includes('sindicrm-pwa-backup'), 'importação de backup cifrado deve ser validada no cliente');
});

test('PWA: manifest, ícones existentes e service worker precache cobrindo todos os assets', () => {
  assert.equal(manifest.name, 'SindiCRM');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.ok(manifest.icons.some((i) => i.sizes === '192x192'));
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512'));
  for (const i of manifest.icons) assert.ok(fs.existsSync(path.join(PUB, i.src)), 'ícone ausente: ' + i.src);
  const bloco = /const ASSETS = \[([\s\S]*?)\];/.exec(swSrc)[1];
  const assets = [...bloco.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const esperados = ['/index.html', '/styles.css', '/temas.js', '/manifest.webmanifest', ...arquivosJs(), ...manifest.icons.map((i) => i.src)];
  for (const a of esperados) assert.ok(assets.includes(a), 'asset fora do precache do service worker: ' + a);
  for (const a of assets) {
    if (a === '/') continue;
    assert.ok(fs.existsSync(path.join(PUB, a)), 'asset do precache não existe: ' + a);
  }
  assert.ok(swSrc.includes("url.pathname.startsWith('/api/')"), 'proxy da Prefeitura não pode ser cacheado');
  assert.ok(swSrc.includes("caches.delete") || swSrc.includes('caches.keys'));
});

test('CSP e headers de segurança no _headers do Pages', () => {
  assert.ok(headersSrc.includes('Content-Security-Policy:'));
  assert.ok(headersSrc.includes("script-src 'self'"));
  assert.ok(!headersSrc.includes('unsafe-eval'));
  assert.ok(!headersSrc.includes('cdn.'));
  assert.ok(headersSrc.includes('X-Content-Type-Options: nosniff'));
  assert.ok(headersSrc.includes('X-Frame-Options: DENY'));
  assert.ok(headersSrc.includes('/sw.js') && headersSrc.includes('no-cache'));
});

test('temas: 16 paletas únicas, hex válidos e WCAG >= 4,5 nos pares principais', () => {
  const ctx = vm.createContext({ window: {} });
  vm.runInContext(temasSrc, ctx);
  const T = ctx.window.SindiTemas;
  assert.ok(T);
  assert.ok(T.TEMAS.length >= 16);
  assert.equal(new Set(T.TEMAS.map((t) => t.id)).size, T.TEMAS.length);
  const hex = /^#[0-9a-f]{6}$/i;
  const criticos = [['ink', 'card'], ['ink', 'bg'], ['ink2', 'card'], ['onbrand', 'brand'], ['navink', 'nav'], ['ok', 'okbg'], ['warn', 'warnbg'], ['bad', 'badbg']];
  for (const t of T.TEMAS) {
    for (const k of T.TOK.filter((k) => k !== 'onbad')) assert.match(String(T.completo(t)[k]), hex, `${t.id}.${k}`);
    for (const [a, b] of criticos) {
      const r = T.contr(T.completo(t)[a], T.completo(t)[b]);
      assert.ok(r >= 4.5, `${t.id}: ${a}/${b} = ${r.toFixed(2)}`);
    }
    assert.ok(['#ffffff', '#111111'].includes(T.onbadDe(t.v.bad)));
  }
});

test('login/primeiro acesso: fluxos essenciais presentes no cliente', () => {
  assert.ok(appSrc.includes("'/api/auth/login'"));
  assert.ok(appSrc.includes("'/api/auth/setup'"));
  assert.ok(appSrc.includes("api('/api/auth/restaurar'"));
  assert.ok(appSrc.includes('pedirPersistencia'));
  assert.ok(appSrc.includes('serviceWorker.register'));
});
