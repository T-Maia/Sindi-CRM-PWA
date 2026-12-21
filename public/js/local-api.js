// Browser-local API: dispatches the same route shapes the V16 client expects
// to the in-browser repository. There is no network/server in the data path;
// only the Prefeitura proxy is fetched same-origin when syncing.

import D from './domain.js';
import { openIndexedDb } from './idb.js';
import { LocalRepo } from './store.js';
import Prefeitura from './prefeitura.js';
import { lerXlsx } from './xlsx.js';

export const TAB_ID = (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function')
  ? globalThis.crypto.randomUUID()
  : 'tab-' + Date.now().toString(36) + Math.random().toString(36).slice(2);

export function aceitaBroadcast(data, meuId = TAB_ID) {
  return !!(data && data.tipo === 'dados' && data.source !== meuId);
}

export function notificarOutrasAbas() {
  try {
    if (typeof BroadcastChannel === 'function') {
      const bc = new BroadcastChannel('sindicrm');
      bc.postMessage({ tipo: 'dados', source: TAB_ID });
      bc.close();
    }
  } catch {}
}

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const ok = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: JSON_HEADERS });
const erro = (status, obj) => new Response(JSON.stringify(obj), { status, headers: JSON_HEADERS });
const texto = (status, tipo, corpo, extra = {}) => new Response(corpo, { status, headers: { 'Content-Type': tipo, 'Cache-Control': 'no-store', ...extra } });

const CORPO_MAX = 25 * 1024 * 1024;

function cabecalho(opts, nome) {
  const h = (opts && opts.headers) || {};
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === nome.toLowerCase()) return v;
  return '';
}

function lerCorpo(opts) {
  const raw = opts && opts.body;
  if (raw === undefined || raw === null) return { body: null, bruto: null };
  if (typeof raw === 'string') {
    const ct = String(cabecalho(opts, 'content-type') || '');
    if (ct.includes('application/json') || raw.trim().startsWith('{') || raw.trim().startsWith('[')) {
      try { return { body: JSON.parse(raw || '{}'), bruto: raw }; } catch { return { body: null, bruto: raw }; }
    }
    return { body: raw, bruto: raw };
  }
  if (raw instanceof ArrayBuffer) return { body: null, bruto: new Uint8Array(raw) };
  if (ArrayBuffer.isView(raw)) return { body: null, bruto: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) };
  return { body: raw, bruto: raw };
}

export function createLocalApi({ repo, prefeitura, fetchImpl } = {}) {
  const pref = prefeitura || new Prefeitura({ fetchImpl: fetchImpl || ((...a) => globalThis.fetch(...a)) });
  // Last preview bundle kept briefly in memory so "Aplicar" reuses exactly
  // what "Verificar novidades" downloaded (the upstream bundle is ~50 MB).
  const PREVIEW_TTL_MS = 10 * 60 * 1000;
  let previewCache = null;
  const chavePreview = (exercicio, mes) => (repo.usuario ? repo.usuario.id : '') + '|' + String(exercicio || '').trim() + '|' + String(mes || '').trim();
  const previewValido = (exercicio, mes) => !!previewCache && Date.now() - previewCache.at <= PREVIEW_TTL_MS && previewCache.key === chavePreview(exercicio, mes);
  const guardarPreview = (exercicio, mes, bundle) => {
    if (bundle && bundle.competencia) previewCache = { key: chavePreview(exercicio, mes), at: Date.now(), bundle };
  };
  const limparPreview = () => { previewCache = null; };

  const auditar = async (ctx, acao, entidade, entidadeId, entidadeNome, campos = [], contexto = {}, resultado = 'ok') => {
    const u = repo.usuario;
    try {
      await repo.registrarAuditoria({
        usuarioId: u ? u.id : null, usuarioNome: u ? u.nome : 'sistema', acao, entidade,
        entidadeId: entidadeId || '', entidadeNome: entidadeNome || '', campos, contexto, resultado
      });
    } catch {}
  };

  const sessao = () => {
    if (!repo.usuario || !repo.keys) return { authenticated: false, needsSetup: !repo.temUsuarios() };
    return { authenticated: true, csrfToken: 'local', nome: repo.usuario.nome, papel: repo.usuario.papel };
  };

  const resultadoLogin = (u) => ({ ok: true, csrfToken: 'local', nome: u.nome, papel: u.papel });

  // ---------------------------------------------------------------------
  // Auth
  // ---------------------------------------------------------------------
  const hHealth = () => ok({ ok: true, versao: D.VERSAO, local: true });
  const hSessao = async () => {
    if (repo.usuario && repo.keys) await repo.validarSessaoAtual();
    return ok(sessao());
  };
  const hSetup = async (ctx) => {
    if (repo.temUsuarios()) return erro(409, { erro: 'O sistema já possui usuários cadastrados' });
    const r = await repo.setupInicial(ctx.body || {});
    if (r.er) return erro(422, { erros: r.er });
    return ok(resultadoLogin(r.usuario));
  };
  const hLogin = async (ctx) => {
    const { login, senha } = ctx.body || {};
    const r = await repo.autenticar(String(login || '').trim().toLowerCase(), String(senha || ''));
    if (!r.ok) return erro(401, { erro: 'Usuário ou senha inválidos' });
    return ok(resultadoLogin(r.usuario));
  };
  const hLogout = async (ctx) => {
    await repo.logout();
    limparPreview();
    return ok({ ok: true });
  };
  const hTrocarSenhaPropria = async (ctx) => {
    const { senhaAtual, novaSenha } = ctx.body || {};
    const r = await repo.trocarSenhaPropria(repo.usuario.id, String(senhaAtual || ''), String(novaSenha || ''));
    if (r.er) return erro(422, { erros: r.er });
    await auditar(ctx, 'trocar_senha', 'usuario', repo.usuario.id, repo.usuario.nome);
    return ok({ ok: true });
  };
  const hRestaurarAuth = async (ctx) => {
    const b = ctx.body || {};
    try {
      const r = await repo.importarBackupArquivo(b.backup, { login: b.login, senha: b.senha });
      limparPreview();
      return ok(resultadoLogin(r.usuario));
    } catch (e) {
      return erro(422, { erros: [e.message] });
    }
  };

  // ---------------------------------------------------------------------
  // Bootstrap & catalogs
  // ---------------------------------------------------------------------
  const hBootstrap = (ctx) => {
    const hoje = D.hojeISO(), agora = D.agoraLocal();
    const comp = D.normComp(ctx.query.get('comp') || '') || D.competenciaPadrao();
    return ok({
      versao: D.VERSAO, hoje, agora, competenciaPadrao: comp,
      painel: repo.painel(comp, hoje, agora),
      catalogo: repo.catalogo(),
      contagens: repo.contagens(),
      competenciasConferidas: repo.competenciasConferidas(),
      ultimasImportacoes: repo.ultimasImportacoes(5),
      syncAuto: 0,
      ultimaSync: repo.metaGet('ultima_sync') || null,
      ultimaSyncCompetencia: repo.metaGet('ultima_sync_competencia') || null,
      constantes: {
        STATUS: D.STATUS, REGIMES: D.REGIMES, MOTIVOS: D.MOTIVOS, MOTIVOS_DESC: D.MOTIVOS_DESC,
        MODAL: D.MODAL, SETORES: D.SETORES, STAT_AT: D.STAT_AT, VINC: D.VINC,
        SECOES: D.SECOES, CAMPOS: D.CAMPOS, CATALOGO: D.CATALOGO
      }
    });
  };

  // ---------------------------------------------------------------------
  // Filiados
  // ---------------------------------------------------------------------
  const hListarFiliados = async (ctx) => {
    const page = Math.max(1, Number(ctx.query.get('page')) || 1);
    const pageSize = Math.min(500, Math.max(1, Number(ctx.query.get('pageSize')) || 100));
    return ok(await repo.listFiliados({ q: ctx.query.get('q') || '', status: ctx.query.get('status') || '', page, pageSize }));
  };
  const hDetalheFiliado = (ctx) => {
    const full = repo.getFiliadoFull(ctx.params.id);
    if (!full) return erro(404, { erro: 'Filiado não encontrado' });
    const atendimentos = [...repo.atendimentos.values()].filter((a) => a.filiadoId === full.id)
      .sort((a, b) => String(b.dateStart).localeCompare(String(a.dateStart)))
      .map((r) => {
        const u = repo.usuarios.get(r.usuarioId);
        const x = repo.getAtendimento(r.id) || r;
        return { ...x, usuarioNome: u ? u.nome : (x.usuarioNome || '') };
      });
    return ok({
      filiado: full, dependentes: full.dependentes, historico: full.historico, ocorrencias: full.ocorrenciasApi,
      atendimentos, situacaoAtual: D.situacaoAtualDe(full.ocorrenciasApi, D.hojeISO())
    });
  };
  const hCriarFiliado = async (ctx) => {
    const r = await repo.createFiliado(ctx.body || {}, { usuarioId: repo.usuario.id });
    if (r.er) return erro(422, { erros: r.er });
    await auditar(ctx, 'criar_filiado', 'filiado', r.id, String((ctx.body || {}).name || ''), ['cadastro']);
    return ok({ id: r.id, ok: true }, 201);
  };
  const hAtualizarFiliado = async (ctx) => {
    const r = await repo.updateFiliado(ctx.params.id, ctx.body || {}, { usuarioId: repo.usuario.id });
    if (r.er) return erro(422, { erros: r.er });
    if (r.conflito) return erro(409, { erro: 'Este cadastro foi alterado por outro atendimento. Recarregue a ficha antes de salvar.', updatedAt: r.updatedAt });
    await auditar(ctx, 'editar_filiado', 'filiado', r.id, String((ctx.body || {}).name || ''), r.campos || []);
    return ok({ ok: true, id: r.id });
  };
  const hExcluirFiliado = async (ctx) => {
    const alvo = repo.getFiliadoFull(ctx.params.id);
    if (!alvo) return erro(404, { erro: 'Filiado não encontrado' });
    await repo.deleteFiliado(ctx.params.id);
    await auditar(ctx, 'excluir_filiado', 'filiado', ctx.params.id, alvo.name);
    return ok({ ok: true });
  };

  // ---------------------------------------------------------------------
  // Conference
  // ---------------------------------------------------------------------
  const hConferir = async (ctx) => {
    const { filiadoId, competencia, ok: deuOk, motivo } = ctx.body || {};
    const alvo = repo.getFiliadoFull(String(filiadoId || ''));
    const r = await repo.conferirFolha(String(filiadoId || ''), competencia, deuOk !== false, String(motivo || ''), { usuarioId: repo.usuario.id });
    if (!r.ok) return erro(422, { erros: [r.erro || 'Não foi possível conferir'] });
    await auditar(ctx, deuOk !== false ? 'conferir_folha' : 'marcar_pendencia', 'folha', String(filiadoId || ''), alvo ? alvo.name : '', [], { competencia: D.normComp(competencia), ok: deuOk !== false, motivo: String(motivo || '') });
    return ok({ ok: true, snap: r.snap });
  };
  const hDesfazer = async (ctx) => {
    const { filiadoId, competencia } = ctx.body || {};
    const alvo = repo.getFiliadoFull(String(filiadoId || ''));
    const r = await repo.desfazerFolha(String(filiadoId || ''), competencia, { usuarioId: repo.usuario.id });
    if (!r.ok) return erro(422, { erros: [r.erro || 'Não há marcação para desfazer'] });
    await auditar(ctx, 'desfazer_folha', 'folha', String(filiadoId || ''), alvo ? alvo.name : '', [], { competencia: D.normComp(competencia) });
    return ok(r);
  };
  const hConferencia = (ctx) => ok(repo.conferenciaLista({
    competencia: ctx.query.get('competencia') || '', f: ctx.query.get('f') || '', p: ctx.query.get('p') || '', q: ctx.query.get('q') || ''
  }));

  // ---------------------------------------------------------------------
  // Atendimentos / agenda
  // ---------------------------------------------------------------------
  const hCriarAtendimento = async (ctx) => {
    const r = await repo.createAtendimento(ctx.body || {}, { usuarioId: repo.usuario.id });
    if (r.er) return erro(422, { erros: r.er });
    const nome = (repo.getFiliadoFull((ctx.body || {}).filiadoId) || {}).name || '';
    await auditar(ctx, 'criar_atendimento', 'atendimento', r.id, nome, ['cadastro']);
    return ok({ id: r.id, ok: true }, 201);
  };
  const hAtualizarAtendimento = async (ctx) => {
    const anterior = repo.getAtendimento(ctx.params.id);
    const r = await repo.updateAtendimento(ctx.params.id, ctx.body || {}, { usuarioId: repo.usuario.id });
    if (r.er) return erro(422, { erros: r.er });
    await auditar(ctx, 'editar_atendimento', 'atendimento', ctx.params.id, anterior ? anterior.filiadoName : '', ['dados do atendimento']);
    return ok({ ok: true, id: r.id });
  };
  const hExcluirAtendimento = async (ctx) => {
    const anterior = repo.getAtendimento(ctx.params.id);
    await repo.deleteAtendimento(ctx.params.id);
    await auditar(ctx, 'excluir_atendimento', 'atendimento', ctx.params.id, anterior ? anterior.filiadoName : '', [], { assunto: anterior ? anterior.name : '' });
    return ok({ ok: true });
  };
  const hAgenda = (ctx) => {
    const mes = /^\d{4}-\d{2}$/.test(ctx.query.get('mes') || '') ? ctx.query.get('mes') : D.hojeISO().slice(0, 7);
    return ok(repo.agendaDoMes(mes));
  };

  // ---------------------------------------------------------------------
  // Imports / Prefeitura sync
  // ---------------------------------------------------------------------
  const hImportarCSV = async (ctx) => {
    const b = ctx.body || {};
    const r = await repo.importarCSV(String(b.csv || ''), { dryRun: !!b.dryRun, arquivo: String(b.arquivo || 'colado.csv'), usuarioId: repo.usuario.id });
    if (r.erro) return erro(422, { erros: [r.erro] });
    if (!r.dryRun) await auditar(ctx, 'importar_csv', 'importacao', '', String(b.arquivo || 'colado.csv'), [], { novos: r.R.novos, atualizados: r.R.atualizados, avisos: (r.R.erros || []).length });
    return ok(r);
  };

  const hImportarArquivo = async (ctx) => {
    const corpo = ctx.bruto;
    if (!corpo || !corpo.length) return erro(422, { erros: ['Arquivo vazio'] });
    if (corpo.length > CORPO_MAX) return erro(413, { erro: 'Arquivo excede o limite de 25 MB' });
    const nome = String(ctx.query.get('arquivo') || '').toLowerCase();
    let rows;
    try {
      const isZip = corpo[0] === 0x50 && corpo[1] === 0x4b;
      if (isZip || nome.endsWith('.xlsx') || nome.endsWith('.xls')) {
        rows = await lerXlsx(corpo);
      } else {
        let txt = new TextDecoder('utf-8').decode(corpo);
        if (txt.includes('\uFFFD')) txt = new TextDecoder('windows-1252').decode(corpo);
        rows = D.parseCSV(txt);
        const cab = (rows.shift() || []).map((x) => String(x).trim());
        rows = rows.map((linha) => { const o = {}; cab.forEach((k, i) => { o[k] = linha[i] ?? ''; }); return o; });
      }
    } catch (e) {
      return erro(422, { erros: ['Não foi possível ler o arquivo: ' + e.message] });
    }
    const r = await repo.importarLinhasPrefeitura(rows, {
      detectarSaida: ctx.query.get('detectarSaida') !== '0',
      dryRun: ctx.query.get('dryRun') === '1',
      arquivo: String(ctx.query.get('arquivo') || 'arquivo'),
      usuarioId: repo.usuario.id
    });
    if (r.erro) return erro(422, { erros: [r.erro], st: r.st });
    if (!r.dryRun) await auditar(ctx, 'importar_arquivo', 'importacao', '', String(ctx.query.get('arquivo') || 'arquivo'), [], { competencia: r.competencia || '', novos: r.R.novos, enriquecidos: r.R.enriquecidos });
    return ok(r);
  };

  const hImportarPrefeitura = async (ctx) => {
    const b = ctx.body || {};
    const { exercicio, mes, dryRun, progresso } = b;
    const usarCache = (pedidoDry) => !pedidoDry && previewValido(exercicio, mes);
    if (progresso) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          const mandar = (obj) => { try { controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n')); } catch {} };
          (async () => {
            try {
              mandar({ etapa: 'inicio', id: 'inicio', mensagem: 'Conectando à API da Prefeitura…' });
              let bundle;
              if (usarCache(dryRun)) {
                bundle = previewCache.bundle;
                mandar({ etapa: 'buscando', id: 'preview', mensagem: 'Usando os dados já verificados desta competência…' });
                mandar({ etapa: 'feito', id: 'preview', mensagem: 'Preview reutilizado sem baixar tudo de novo' });
              } else {
                bundle = await pref.buscarBundle({ exercicio, mes, aoAndar: (etapa, id, mensagem) => mandar({ etapa, id, mensagem }) });
              }
              if (!bundle.competencia) { mandar({ etapa: 'erro', mensagem: 'Informe exercício e mês válidos' }); return; }
              mandar({ etapa: 'cruzando', id: 'cruza', mensagem: 'Comparando com a base local e montando o preview…' });
              const r = await repo.aplicarSyncBundle(bundle, { dryRun: !!dryRun, usuarioId: repo.usuario.id });
              await auditar(ctx, 'importar_api', 'importacao', '', 'API Transparência', [], { competencia: bundle.competencia, novos: r.R.novos, enriquecidos: r.R.enriquecidos, ocorrencias: r.R.ocorrenciasRegistradas || 0, avisos: (bundle.erros || []).length, dryRun: !!dryRun });
              if (dryRun) guardarPreview(exercicio, mes, bundle);
              else { limparPreview(); notificarOutrasAbas(); }
              mandar({ etapa: 'pronto', resultado: { ...r, errosUpstream: bundle.erros, competencia: bundle.competencia } });
            } catch (e) {
              mandar({ etapa: 'erro', mensagem: 'Falha ao sincronizar: ' + e.message });
            } finally { try { controller.close(); } catch {} }
          })();
        }
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
    let bundle;
    if (usarCache(dryRun)) bundle = previewCache.bundle;
    else bundle = await pref.buscarBundle({ exercicio, mes });
    if (!bundle.competencia) return erro(422, { erros: bundle.erros.length ? bundle.erros : ['Informe exercício e mês válidos'] });
    const r = await repo.aplicarSyncBundle(bundle, { dryRun: !!dryRun, usuarioId: repo.usuario.id });
    if (dryRun) guardarPreview(exercicio, mes, bundle);
    else { limparPreview(); notificarOutrasAbas(); }
    await auditar(ctx, 'importar_api', 'importacao', '', 'API Transparência', [], { competencia: bundle.competencia, novos: r.R.novos, enriquecidos: r.R.enriquecidos, ocorrencias: r.R.ocorrenciasRegistradas || 0, avisos: (bundle.erros || []).length });
    return ok({ ...r, errosUpstream: bundle.erros, competencia: bundle.competencia });
  };

  const hSincronizarOcorrencias = async (ctx) => {
    const full = repo.getFiliadoFull(ctx.params.id);
    if (!full) return erro(404, { erro: 'Filiado não encontrado' });
    if (!full.apiServidorId) return erro(422, { erros: ['Este cadastro ainda não está vinculado à API da Prefeitura (sem ServidorId).'] });
    const dados = await pref.buscarOcorrenciasServidor(full.apiServidorId);
    const r = await repo.registrarOcorrenciasServidor(ctx.params.id, dados);
    return ok({ ...r, errosUpstream: dados.erros });
  };

  const hImportacoes = () => ok(repo.ultimasImportacoes(50));

  // ---------------------------------------------------------------------
  // Exports
  // ---------------------------------------------------------------------
  const hExportarCSV = () => texto(200, 'text/csv; charset=utf-8', D.exportarCSV(repo.carregarDataset()), { 'Content-Disposition': `attachment; filename="sindicrm-filiados-${D.hojeISO()}.csv"` });
  const hModeloCSV = () => texto(200, 'text/csv; charset=utf-8', D.modeloCSV(), { 'Content-Disposition': 'attachment; filename="modelo-filiados.csv"' });

  // ---------------------------------------------------------------------
  // Backups
  // ---------------------------------------------------------------------
  const hBackups = () => ok(repo.listarBackups());
  const hExportarBackup = async (ctx) => {
    const r = await repo.exportarBackupArquivo();
    await auditar(ctx, 'exportar_backup', 'backup', '', r.nome, [], { filiados: r.contagem.filiados, atendimentos: r.contagem.atendimentos });
    return ok({ nome: r.nome, dados: r.dados });
  };
  const hRestaurarBackup = async (ctx) => {
    const b = ctx.body || {};
    try {
      if (b.arquivo) {
        const r = await repo.restaurarBackup(String(b.arquivo));
        limparPreview();
        await auditar(ctx, 'restaurar_backup', 'backup', '', String(b.arquivo), [], { rotulo: r.rotulo || '', salvoEm: r.salvoEm || '' });
        return ok(r);
      }
      if (b.backup) {
        const r = await repo.importarBackupArquivo(b.backup, { login: b.login, senha: b.senha });
        limparPreview();
        return ok({ ok: true, nome: (r.usuario || {}).nome || '' });
      }
      return erro(422, { erros: ['Informe o arquivo do snapshot ou o backup cifrado com usuário e senha'] });
    } catch (e) {
      return erro(422, { erros: [e.message] });
    }
  };

  // ---------------------------------------------------------------------
  // Users (admin)
  // ---------------------------------------------------------------------
  const hListarUsuarios = () => ok(repo.listarUsuarios());
  const hCriarUsuario = async (ctx) => {
    const b = ctx.body || {};
    const r = await repo.criarUsuario(b);
    if (r.er) return erro(422, { erros: r.er });
    await auditar(ctx, 'criar_usuario', 'usuario', r.id, String(b.login || ''), [], { papel: String(b.papel || '') });
    return ok({ id: r.id, ok: true }, 201);
  };
  const hEditarUsuario = async (ctx) => {
    const alvo = repo.usuarios.get(ctx.params.id);
    const b = ctx.body || {};
    const r = await repo.editarUsuario(ctx.params.id, b);
    if (r.er) return erro(422, { erros: r.er });
    const campos = ['nome', 'papel', 'ativo'].filter((k) => b[k] !== undefined);
    await auditar(ctx, 'editar_usuario', 'usuario', ctx.params.id, alvo ? alvo.nome : '', campos, { papel: String(b.papel || (alvo && alvo.papel) || '') });
    return ok({ ok: true });
  };
  const hDefinirSenhaUsuario = async (ctx) => {
    const alvo = repo.usuarios.get(ctx.params.id);
    const r = await repo.definirSenha(ctx.params.id, String((ctx.body || {}).senha || ''));
    if (r.er) return erro(422, { erros: r.er });
    await auditar(ctx, 'redefinir_senha', 'usuario', ctx.params.id, alvo ? alvo.nome : '');
    return ok({ ok: true });
  };

  // ---------------------------------------------------------------------
  // Audit (admin)
  // ---------------------------------------------------------------------
  const hListarAuditoria = async (ctx) => {
    const q = ctx.query;
    const r = repo.listarAuditoria({
      usuario: q.get('usuario') || '', acao: q.get('acao') || '', de: q.get('de') || '', ate: q.get('ate') || '',
      page: Number(q.get('page')) || 1, pageSize: Math.min(500, Number(q.get('pageSize')) || 100)
    });
    await auditar(ctx, 'consultar_auditoria', 'auditoria', '', '', [], { usuario: q.get('usuario') || '', acao: q.get('acao') || '' });
    return ok({ ...r, acoes: repo.acoesAuditadas(), usuarios: repo.listarUsuarios().map((u) => u.nome) });
  };
  const hIntegridadeAuditoria = async (ctx) => {
    const r = await repo.verificarAuditoria();
    await auditar(ctx, 'verificar_integridade', 'auditoria', '', '', [], { ok: r.ok, total: r.total });
    return ok(r);
  };
  const hCsvAuditoria = async (ctx) => {
    const q = ctx.query;
    const csv = repo.exportarAuditoriaCSV({ usuario: q.get('usuario') || '', acao: q.get('acao') || '', de: q.get('de') || '', ate: q.get('ate') || '' });
    await auditar(ctx, 'exportar_auditoria', 'auditoria', '', '', [], {});
    return texto(200, 'text/csv; charset=utf-8', csv, { 'Content-Disposition': `attachment; filename="auditoria-${D.hojeISO()}.csv"` });
  };

  // ---------------------------------------------------------------------
  // Route table: [method, regex, papeis (null = public, 'auth' = any), handler]
  // ---------------------------------------------------------------------
  const AUTH = 'auth';
  const ROTAS = [
    ['GET', /^\/api\/health$/, null, hHealth],
    ['GET', /^\/api\/auth\/session$/, null, hSessao],
    ['POST', /^\/api\/auth\/setup$/, null, hSetup],
    ['POST', /^\/api\/auth\/login$/, null, hLogin],
    ['POST', /^\/api\/auth\/restaurar$/, null, hRestaurarAuth],
    ['POST', /^\/api\/auth\/logout$/, AUTH, hLogout],
    ['POST', /^\/api\/auth\/senha$/, AUTH, hTrocarSenhaPropria],
    ['GET', /^\/api\/crm\/bootstrap$/, AUTH, hBootstrap],
    ['GET', /^\/api\/crm\/filiados$/, AUTH, hListarFiliados],
    ['POST', /^\/api\/crm\/filiados$/, ['admin', 'colaborador'], hCriarFiliado],
    ['GET', /^\/api\/crm\/filiados\/(?<id>[^/]+)$/, AUTH, hDetalheFiliado],
    ['PUT', /^\/api\/crm\/filiados\/(?<id>[^/]+)$/, ['admin', 'colaborador'], hAtualizarFiliado],
    ['DELETE', /^\/api\/crm\/filiados\/(?<id>[^/]+)$/, ['admin'], hExcluirFiliado],
    ['POST', /^\/api\/crm\/filiados\/(?<id>[^/]+)\/ocorrencias\/sincronizar$/, ['admin'], hSincronizarOcorrencias],
    ['GET', /^\/api\/crm\/folha\/conferencia$/, AUTH, hConferencia],
    ['POST', /^\/api\/crm\/folha\/conferir$/, ['admin', 'colaborador'], hConferir],
    ['POST', /^\/api\/crm\/folha\/desfazer$/, ['admin', 'colaborador'], hDesfazer],
    ['GET', /^\/api\/crm\/atendimentos$/, AUTH, (ctx) => {
      const page = Math.max(1, Number(ctx.query.get('page')) || 1);
      const pageSize = Math.min(500, Math.max(1, Number(ctx.query.get('pageSize')) || 100));
      return ok(repo.listAtendimentos({ q: ctx.query.get('q') || '', status: ctx.query.get('status') || '', page, pageSize }));
    }],
    ['POST', /^\/api\/crm\/atendimentos$/, ['admin', 'colaborador'], hCriarAtendimento],
    ['GET', /^\/api\/crm\/atendimentos\/(?<id>[^/]+)$/, AUTH, (ctx) => {
      const a = repo.getAtendimento(ctx.params.id);
      return a ? ok(a) : erro(404, { erro: 'Atendimento não encontrado' });
    }],
    ['PUT', /^\/api\/crm\/atendimentos\/(?<id>[^/]+)$/, ['admin', 'colaborador'], hAtualizarAtendimento],
    ['DELETE', /^\/api\/crm\/atendimentos\/(?<id>[^/]+)$/, ['admin', 'colaborador'], hExcluirAtendimento],
    ['GET', /^\/api\/crm\/agenda$/, AUTH, hAgenda],
    ['POST', /^\/api\/crm\/importar\/csv$/, ['admin'], hImportarCSV],
    ['POST', /^\/api\/crm\/importar\/arquivo$/, ['admin'], hImportarArquivo],
    ['POST', /^\/api\/crm\/importar\/prefeitura$/, ['admin'], hImportarPrefeitura],
    ['GET', /^\/api\/crm\/importacoes$/, ['admin'], hImportacoes],
    ['GET', /^\/api\/crm\/exportar\/csv$/, AUTH, hExportarCSV],
    ['GET', /^\/api\/crm\/modelo\/csv$/, AUTH, hModeloCSV],
    ['GET', /^\/api\/crm\/backups$/, ['admin'], hBackups],
    ['POST', /^\/api\/crm\/backups\/exportar$/, ['admin'], hExportarBackup],
    ['POST', /^\/api\/crm\/backups\/restaurar$/, ['admin'], hRestaurarBackup],
    ['GET', /^\/api\/crm\/usuarios$/, ['admin'], hListarUsuarios],
    ['POST', /^\/api\/crm\/usuarios$/, ['admin'], hCriarUsuario],
    ['PUT', /^\/api\/crm\/usuarios\/(?<id>[^/]+)$/, ['admin'], hEditarUsuario],
    ['PUT', /^\/api\/crm\/usuarios\/(?<id>[^/]+)\/senha$/, ['admin'], hDefinirSenhaUsuario],
    ['GET', /^\/api\/crm\/auditoria$/, ['admin'], hListarAuditoria],
    ['GET', /^\/api\/crm\/auditoria\/integridade$/, ['admin'], hIntegridadeAuditoria],
    ['GET', /^\/api\/crm\/auditoria\/csv$/, ['admin'], hCsvAuditoria]
  ];

  return async function localFetch(rota, opts = {}) {
    let path, queryStr;
    const raw = String(rota || '');
    const qi = raw.indexOf('?');
    if (qi >= 0) { path = raw.slice(0, qi); queryStr = raw.slice(qi + 1); }
    else { path = raw; queryStr = ''; }
    let pathname;
    try { pathname = decodeURI(new URL(raw, 'https://local.invalid').pathname); } catch { return erro(400, { erro: 'URL inválida' }); }
    if (pathname !== path && pathname !== path.replace(/\/+$/, '')) { /* keep URL-decoded path */ }
    path = pathname;
    const query = new URLSearchParams(queryStr);
    const method = String(opts.method || 'GET').toUpperCase();
    const { body, bruto } = lerCorpo(opts);
    for (const [m, re, papeis, handler] of ROTAS) {
      if (m !== method) continue;
      const match = re.exec(path);
      if (!match) continue;
      if (papeis !== null) {
        if (!repo.usuario || !repo.keys) return erro(401, { erro: 'Faça login para continuar' });
        if (!(await repo.validarSessaoAtual())) return erro(401, { erro: 'Faça login para continuar' });
        if (papeis !== AUTH && !papeis.includes(repo.usuario.papel)) {
          await auditar({}, 'acesso_negado', 'rota', path, '', [], {}, 'negado');
          return erro(403, { erro: 'Seu perfil não tem permissão para esta ação' });
        }
      }
      const ctx = { repo, method, path, query, body, bruto, params: match.groups || {}, opts };
      try {
        const resp = await handler(ctx);
        if (method !== 'GET' && resp && resp.ok && !path.startsWith('/api/auth/') && path !== '/api/crm/importar/prefeitura') {
          notificarOutrasAbas();
        }
        return resp;
      } catch (e) {
        return erro(500, { erro: e.message || 'Erro interno' });
      }
    }
    return erro(404, { erro: 'Rota não encontrada' });
  };
}

let repoPromise = null;
export function getLocalRepo() {
  if (!repoPromise) repoPromise = openIndexedDb().then((db) => new LocalRepo({ db }).init());
  return repoPromise;
}

// Default browser binding used by app.js: opens IndexedDB once.
export async function localFetch(rota, opts = {}) {
  const repo = await getLocalRepo();
  const api = repo.__api || (repo.__api = createLocalApi({ repo }));
  return api(rota, opts);
}
