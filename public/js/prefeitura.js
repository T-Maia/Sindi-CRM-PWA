// Prefeitura transparency API client (browser).
// Calls go through the same-origin Cloudflare Pages Function proxy at
// /api/prefeitura/<path sem /api>; no user data leaves the browser.

import D from './domain.js';

const PREFIXOS = ['/api/pessoal', '/api/trFerias', '/api/trCessao', '/api/trLicencaMedica', '/api/secretariasEmUso', '/api/secretarias'];
const periodoId = (mes) => 9 + Math.ceil(Number(mes) / 2);

const juntaBytes = (chunks, total) => {
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
};

export default class Prefeitura {
  constructor({ fetchImpl, base = '/api/prefeitura', timeoutMs = 150000, maxBytes = 262144000 } = {}) {
    this.fetchImpl = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.base = String(base || '').replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.maxBytes = maxBytes;
  }

  validarRota(rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.startsWith('/api/')) return { ok: false, motivo: 'Caminho deve iniciar com /api/' };
    if (rawPath.includes('..') || rawPath.includes('\\')) return { ok: false, motivo: 'Sequência de caminho inválida' };
    const u = new URL(rawPath, 'https://upstream.invalid');
    if (u.origin !== 'https://upstream.invalid') return { ok: false, motivo: 'Origem externa não permitida' };
    const permitido = PREFIXOS.some((p) => u.pathname === p || u.pathname.startsWith(p + '/'));
    if (!permitido) return { ok: false, motivo: 'Endpoint fora da lista permitida' };
    const ex = u.searchParams.get('exercicio');
    if (ex !== null && ex !== '' && !/^\d{4}$/.test(ex)) return { ok: false, motivo: 'Parâmetro exercicio deve ter 4 dígitos' };
    const mes = u.searchParams.get('mes');
    if (mes !== null && mes !== '' && (!/^\d{1,2}$/.test(mes) || +mes < 1 || +mes > 12)) return { ok: false, motivo: 'Parâmetro mes deve estar entre 1 e 12' };
    return { ok: true, target: u };
  }

  proxiedUrl(rawPath) {
    const [path, query = ''] = String(rawPath).split('?');
    const mapped = path.replace(/^\/api\//, '');
    return this.base + '/' + mapped + (query ? '?' + query : '');
  }

  async #get(rawPath, aoBytes) {
    const check = this.validarRota(rawPath);
    if (!check.ok) {
      const e = new Error(check.motivo);
      e.statusCode = 400;
      throw e;
    }
    let resp;
    try {
      resp = await this.fetchImpl(this.proxiedUrl(rawPath), {
        method: 'GET',
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (e) {
      const timeout = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
      const err = new Error(timeout ? `tempo esgotado após ${Math.round(this.timeoutMs / 1000)}s` : (e.message || 'falha de rede'));
      err.statusCode = timeout ? 504 : 502;
      throw err;
    }
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > this.maxBytes) {
        try { await reader.cancel(); } catch {}
        const e = new Error('Resposta da Prefeitura excede o limite de tamanho');
        e.statusCode = 502;
        throw e;
      }
      chunks.push(value);
      if (aoBytes) aoBytes(total);
    }
    const corpo = juntaBytes(chunks, total);
    let json = null;
    try { json = JSON.parse(new TextDecoder().decode(corpo)); } catch { json = null; }
    return { status: resp.status, ok: resp.ok, corpo, json };
  }

  async #tentar(chave, rota, erros, aoBytes) {
    try {
      const r = await this.#get(rota, aoBytes);
      if (!r.ok) { erros.push(`${chave}: HTTP ${r.status} (${rota})`); return []; }
      return D.extrairArray(r.json);
    } catch (e) {
      erros.push(`${chave}: ${e.message}`);
      return [];
    }
  }

  async buscarBundle({ exercicio, mes, aoAndar }) {
    exercicio = String(exercicio || '').trim();
    mes = String(mes || '').trim();
    const erros = [];
    if (!/^\d{4}$/.test(exercicio)) { erros.push('exercicio deve ter 4 dígitos'); exercicio = String(new Date().getFullYear()); }
    const mesN = Number(mes);
    if (!Number.isInteger(mesN) || mesN < 1 || mesN > 12) erros.push('mes deve estar entre 1 e 12');
    const competencia = D.normComp(String(mesN).padStart(2, '0') + '/' + exercicio);
    const passo = async (id, rotulo, rota, mostrarBytes = false) => {
      if (aoAndar) aoAndar('buscando', id, rotulo);
      const antes = erros.length;
      let ultimo = 0;
      const itens = await this.#tentar(id, rota, erros, mostrarBytes && aoAndar ? (total) => {
        if (total - ultimo >= 2097152) {
          ultimo = total;
          aoAndar('baixando', id, `${rotulo}: ${(total / 1048576).toFixed(1)} MB recebidos…`);
        }
      } : null);
      if (aoAndar) {
        if (erros.length > antes) aoAndar('aviso', id, `${rotulo}: ${erros[erros.length - 1]}`);
        else aoAndar('feito', id, `${rotulo}: ${itens.length} registro(s)`);
      }
      return itens;
    };
    const servidorRows = await passo('servidores', 'Cadastro de servidores', `/api/pessoal/servidor?exercicio=${exercicio}&mes=${mesN}`);
    const idPorMatricula = new Map();
    for (const r of servidorRows) {
      const m = String(r.Matricula ?? '').trim();
      const id = String(r.cd_Servidor ?? '').trim();
      if (m && id) idPorMatricula.set(m, id);
    }
    const pessoaisBrutas = await passo('folha', 'Folha completa (rubricas por servidor)', `/api/pessoal?exercicio=${exercicio}&periodo=${periodoId(mesN)}`, true);
    const linhasPessoais = pessoaisBrutas.filter((r) => {
      const m = Number(r.Mes), a = Number(r.Ano);
      return Number.isFinite(m) && Number.isFinite(a) ? m === mesN && a === Number(exercicio) : true;
    });
    if (pessoaisBrutas.length && !linhasPessoais.length) erros.push(`pessoal: a resposta não contém linhas da competência ${competencia}`);
    if (aoAndar) aoAndar('feito', 'folha', `Folha completa: ${linhasPessoais.length} linhas da competência ${competencia}`);
    for (const r of linhasPessoais) {
      const id = idPorMatricula.get(String(r.Matricula ?? '').trim());
      if (id) r.cd_Servidor = id;
    }
    const lotacoesMap = new Map();
    for (const r of servidorRows) {
      const id = String(r.cd_LotacaoServidor ?? '').trim();
      const nome = String(r.LotacaoServidorNome ?? '').trim();
      if (id && nome) lotacoesMap.set(id, { cd_LotacaoServidor: id, LotacaoServidorNome: nome });
    }
    if (aoAndar) aoAndar('feito', 'lotacoes', `Lotações: ${lotacoesMap.size} unidades`);
    return {
      exercicio, mes: mesN, competencia, linhasPessoais, servidores: servidorRows,
      cargos: await passo('cargos', 'Cargos do quadro', `/api/pessoal/cargo?exercicio=${exercicio}&mes=${mesN}`),
      lotacoes: [...lotacoesMap.values()],
      secretarias: await passo('secretarias', 'Secretarias em uso', '/api/secretariasEmUso'),
      anos: await passo('anos', 'Exercícios disponíveis', '/api/pessoal/anos'),
      ferias: await passo('ferias', 'Férias ativas', '/api/trFerias'),
      licencas: await passo('licencas', 'Licenças médicas', '/api/trLicencaMedica'),
      cessoes: await passo('cessoes', 'Cessões', '/api/trCessao/1'),
      erros
    };
  }

  async buscarOcorrenciasServidor(servidorId) {
    const erros = [];
    const id = String(servidorId || '').trim();
    if (!/^\d+$/.test(id)) return { ferias: [], licencas: [], erros: ['ServidorId inválido'] };
    const ferias = await this.#tentar('ferias_servidor', `/api/trFerias/resumido?servidorId=${id}`, erros);
    const licencas = await this.#tentar('licencas_servidor', `/api/trLicencaMedica/Servidor/${id}`, erros);
    return { ferias, licencas, erros };
  }
}
