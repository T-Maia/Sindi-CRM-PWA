// Shared whitelisted GET proxy to the public Prefeitura transparency API.
// Used by the Cloudflare Pages Function and by the local dev server.
// No user data is stored or forwarded here: only the whitelisted public GET.

export const UPSTREAM = 'https://wstransparencia.guarapari.es.gov.br';
export const PREFIXOS = ['/api/pessoal', '/api/trFerias', '/api/trCessao', '/api/trLicencaMedica', '/api/secretariasEmUso', '/api/secretarias'];

export function validarCaminhoUpstream(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.startsWith('/api/')) return { ok: false, motivo: 'Caminho deve iniciar com /api/' };
  if (rawPath.includes('..') || rawPath.includes('\\')) return { ok: false, motivo: 'Sequência de caminho inválida' };
  let target;
  try { target = new URL(rawPath, UPSTREAM); } catch { return { ok: false, motivo: 'URL malformada' }; }
  if (target.origin !== UPSTREAM) return { ok: false, motivo: 'Origem externa não permitida' };
  const permitido = PREFIXOS.some((p) => target.pathname === p || target.pathname.startsWith(p + '/'));
  if (!permitido) return { ok: false, motivo: 'Endpoint fora da lista permitida' };
  const ex = target.searchParams.get('exercicio');
  if (ex !== null && ex !== '' && !/^\d{4}$/.test(ex)) return { ok: false, motivo: 'Parâmetro exercicio deve ter 4 dígitos' };
  const mes = target.searchParams.get('mes');
  if (mes !== null && mes !== '' && (!/^\d{1,2}$/.test(mes) || +mes < 1 || +mes > 12)) return { ok: false, motivo: 'Parâmetro mes deve estar entre 1 e 12' };
  return { ok: true, target };
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });

// `segments` is the catch-all path after /api/prefeitura/, e.g. ['pessoal','servidor'].
export async function proxyPrefeitura(request, segments, { fetchImpl = globalThis.fetch, upstream = UPSTREAM, timeoutMs = 120000 } = {}) {
  if (request.method !== 'GET') return json(405, { erro: 'Método não permitido' });
  const arr = Array.isArray(segments) ? segments : String(segments || '').split('/');
  const limpo = arr.filter((s) => s !== '').map((s) => decodeURIComponent(s));
  const rawPath = '/api/' + limpo.join('/');
  const url = new URL(request.url);
  const check = validarCaminhoUpstream(rawPath + url.search);
  if (!check.ok) return json(400, { erro: check.motivo });
  try {
    const resp = await fetchImpl(check.target.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json, text/json, */*', 'User-Agent': 'SindiCRM-PWA/1' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    const headers = new Headers();
    const ct = resp.headers.get('content-type');
    headers.set('Content-Type', ct || 'application/json; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    headers.set('Access-Control-Allow-Origin', '*');
    return new Response(resp.body, { status: resp.status, headers });
  } catch (e) {
    const timeout = !!(e && (e.name === 'TimeoutError' || e.name === 'AbortError'));
    if (timeout) return json(504, { erro: `Tempo esgotado aguardando a Prefeitura após ${Math.round(timeoutMs / 1000)}s` });
    return json(502, { erro: 'Falha ao conectar à Prefeitura: ' + e.message });
  }
}
