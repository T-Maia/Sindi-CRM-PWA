// Local-first repository over IndexedDB with WebCrypto encryption.
//
// The working dataset (~4k records) is loaded into memory after unlock; the
// IndexedDB stores are the durable copy. Sensitive fields are encrypted per
// field with the DEK subkey. Snapshots and backup files are encrypted as a
// whole with the same DEK.

import D from './domain.js';
import {
  KDF_ITERACOES, MIN_SENHA, CryptoError,
  wrapDek, unwrapDek, deriveKeys, encryptField, decryptField, blindIndex,
  auditHmac, encryptPayload, decryptPayload, randomId
} from './crypto.js';

export const PAPEIS = ['admin', 'colaborador', 'leitura'];
export const BACKUP_RETENTION = 10;
const ENC_FIELDS = ['cpf', 'rg', 'email', 'telefoneCelular', 'enderecoLogradouro', 'enderecoNumero', 'enderecoBairro', 'enderecoCep'];
const BACKUP_FORMAT = 'sindicrm-pwa-backup';
const BACKUP_FORMAT_VERSION = 1;

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

export class LocalRepo {
  constructor({ db, iteracoes = KDF_ITERACOES } = {}) {
    if (!db) throw new Error('IndexedDB obrigatório');
    this.db = db;
    this.iteracoes = iteracoes;
    this.meta = { schemaVersion: 1 };
    this.usuarios = new Map();
    this.filiados = new Map();
    this.atendimentos = new Map();
    this.conferencias = new Map();
    this.importacoes = [];
    this.catalogoDados = {};
    this.auditoria = [];
    this.snapshots = new Map();
    this.keys = null;
    this.dekBytes = null;
    this.usuario = null;
    this.sessaoVersao = 0;
    this.carregado = false;
  }

  // -----------------------------------------------------------------------
  // Boot / session
  // -----------------------------------------------------------------------
  async init() {
    this.meta = (await this.db.get('meta', 'state')) || { schemaVersion: 1 };
    const us = await this.db.getAll('usuarios');
    this.usuarios = new Map(us.map((u) => [u.id, u]));
    return this;
  }

  temUsuarios() {
    return this.usuarios.size > 0;
  }

  usuarioPublico(u) {
    if (!u) return null;
    return { id: u.id, nome: u.nome, login: u.login, papel: u.papel, ativo: !!u.ativo, criadoEm: u.criadoEm, ultimoLogin: u.ultimoLogin || '', versaoSenha: u.versaoSenha || 1 };
  }

  usuarioPorId(id) {
    return this.usuarioPublico(this.usuarios.get(id));
  }

  usuarioPorLogin(login) {
    const l = String(login || '').trim().toLowerCase();
    for (const u of this.usuarios.values()) if (u.login === l) return this.usuarioPublico(u);
    return null;
  }

  listarUsuarios() {
    return [...this.usuarios.values()].map((u) => this.usuarioPublico(u)).sort((a, b) => a.nome.localeCompare(b.nome));
  }

  #rawUsuarioPorLogin(login) {
    const l = String(login || '').trim().toLowerCase();
    for (const u of this.usuarios.values()) if (u.login === l) return u;
    return null;
  }

  async #persistUsuario(u) {
    this.usuarios.set(u.id, u);
    await this.db.put('usuarios', u.id, u);
  }

  async #gravarMeta() {
    await this.db.put('meta', 'state', this.meta);
  }

  metaGet(chave, def = null) {
    if (!(chave in this.meta)) return def;
    return this.meta[chave] ?? def;
  }

  async metaSet(chave, valor) {
    this.meta[chave] = valor;
    await this.#gravarMeta();
  }

  async setupInicial({ nome = 'Administrador', login = 'admin', senha } = {}) {
    if (this.temUsuarios()) return { er: ['O sistema já possui usuários cadastrados'] };
    const er = this.#validarUsuario({ nome, login, papel: 'admin', senha });
    if (er.er.length) return { er: er.er };
    const dekBytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(dekBytes);
    const chave = await wrapDek(dekBytes, senha, { iteracoes: this.iteracoes });
    const user = {
      id: randomId(), nome: er.nome, login: er.login, papel: 'admin', ativo: true,
      criadoEm: D.agoraLocal(), ultimoLogin: D.agoraLocal(), versaoSenha: 1, chave
    };
    this.keys = await deriveKeys(dekBytes);
    this.dekBytes = dekBytes;
    this.usuario = user;
    this.sessaoVersao = user.versaoSenha;
    await this.#persistUsuario(user);
    this.carregado = true;
    this.meta.admin_criado = '1';
    await this.#gravarMeta();
    await this.registrarAuditoria({ usuarioId: user.id, usuarioNome: user.nome, acao: 'setup_inicial', entidade: 'sistema' });
    return { ok: true, usuario: this.usuarioPublico(user) };
  }

  async autenticar(login, senha) {
    const u = this.#rawUsuarioPorLogin(login);
    if (!u) return { ok: false };
    let dek;
    try {
      dek = await unwrapDek(u.chave, String(senha || ''));
    } catch {
      return { ok: false };
    }
    if (!u.ativo) return { ok: false, inativo: true };
    this.keys = await deriveKeys(dek);
    this.dekBytes = dek;
    await this.#carregarDados();
    this.usuario = u;
    this.sessaoVersao = u.versaoSenha;
    u.ultimoLogin = D.agoraLocal();
    await this.#persistUsuario(u);
    await this.registrarAuditoria({ usuarioId: u.id, usuarioNome: u.nome, acao: 'login', entidade: 'sessao', entidadeId: u.id, entidadeNome: u.nome });
    return { ok: true, usuario: this.usuarioPublico(u) };
  }

  async logout() {
    if (this.usuario && this.keys) {
      try { await this.registrarAuditoria({ usuarioId: this.usuario.id, usuarioNome: this.usuario.nome, acao: 'logout', entidade: 'sessao', entidadeId: this.usuario.id, entidadeNome: this.usuario.nome }); } catch {}
    }
    this.bloquear();
    return { ok: true };
  }

  bloquear() {
    this.keys = null;
    this.dekBytes = null;
    this.usuario = null;
    this.sessaoVersao = 0;
    this.carregado = false;
    this.filiados = new Map();
    this.atendimentos = new Map();
    this.conferencias = new Map();
    this.importacoes = [];
    this.catalogoDados = {};
    this.auditoria = [];
    this.snapshots = new Map();
    D.definirDataset({ filiados: [], atendimentos: [], importacoes: [] });
  }

  // Rechecks the active user against IndexedDB so another tab cannot keep a
  // session after deactivation or password reset (BroadcastChannel + session).
  async validarSessaoAtual() {
    if (!this.usuario || !this.keys) return false;
    const raw = await this.db.get('usuarios', this.usuario.id);
    if (!raw || !raw.ativo || (raw.versaoSenha || 1) !== (this.sessaoVersao || 1)) {
      this.bloquear();
      return false;
    }
    return true;
  }

  // -----------------------------------------------------------------------
  // Users and roles (validation mirrors the reference db.js)
  // -----------------------------------------------------------------------
  #validarUsuario({ nome, login, papel, senha }, idAtual = null) {
    const er = [];
    nome = String(nome || '').trim();
    login = String(login || '').trim().toLowerCase();
    papel = String(papel || '');
    if (nome.length < 2 || nome.length > 80) er.push('Informe o nome do usuário (2 a 80 caracteres)');
    if (!/^[a-z0-9._-]{3,30}$/.test(login)) er.push('Login inválido: 3 a 30 caracteres de a-z, números, ponto, hífen ou sublinhado');
    if (!PAPEIS.includes(papel)) er.push('Papel inválido');
    const existente = this.#rawUsuarioPorLogin(login);
    if (existente && existente.id !== idAtual) er.push('Este login já está em uso');
    if (senha !== undefined && String(senha).length < MIN_SENHA) er.push(`A senha deve ter pelo menos ${MIN_SENHA} caracteres`);
    return { er, nome, login, papel, senha };
  }

  async criarUsuario({ nome, login, senha, papel }) {
    if (!this.keys) throw new CryptoError('Sessão bloqueada');
    const v = this.#validarUsuario({ nome, login, papel, senha });
    if (v.er.length) return { er: v.er };
    const chave = await wrapDek(this.dekBytes, senha, { iteracoes: this.iteracoes });
    const u = { id: randomId(), nome: v.nome, login: v.login, papel: v.papel, ativo: true, criadoEm: D.agoraLocal(), ultimoLogin: '', versaoSenha: 1, chave };
    await this.#persistUsuario(u);
    return { ok: true, id: u.id };
  }

  async editarUsuario(id, { nome, papel, ativo }) {
    const alvo = this.usuarios.get(id);
    if (!alvo) return { er: ['Usuário não encontrado'] };
    const v = this.#validarUsuario({ nome: nome ?? alvo.nome, login: alvo.login, papel: papel ?? alvo.papel, senha: undefined }, id);
    if (v.er.length) return { er: v.er };
    const ativoNovo = ativo === undefined ? alvo.ativo : !!ativo;
    if (alvo.papel === 'admin' && alvo.ativo && (v.papel !== 'admin' || !ativoNovo)) {
      const outrosAdmins = [...this.usuarios.values()].filter((x) => x.papel === 'admin' && x.ativo && x.id !== id).length;
      if (outrosAdmins === 0) return { er: ['Este é o último administrador ativo: crie ou reative outro administrador antes'] };
    }
    alvo.nome = v.nome;
    alvo.papel = v.papel;
    alvo.ativo = ativoNovo;
    await this.#persistUsuario(alvo);
    return { ok: true, usuario: this.usuarioPublico(alvo) };
  }

  async definirSenha(id, novaSenha) {
    if (!this.keys) throw new CryptoError('Sessão bloqueada');
    const alvo = this.usuarios.get(id);
    if (!alvo) return { er: ['Usuário não encontrado'] };
    if (String(novaSenha || '').length < MIN_SENHA) return { er: [`A senha deve ter pelo menos ${MIN_SENHA} caracteres`] };
    alvo.chave = await wrapDek(this.dekBytes, novaSenha, { iteracoes: this.iteracoes });
    alvo.versaoSenha = (alvo.versaoSenha || 1) + 1;
    await this.#persistUsuario(alvo);
    return { ok: true };
  }

  async trocarSenhaPropria(id, senhaAtual, novaSenha) {
    if (!this.keys) throw new CryptoError('Sessão bloqueada');
    const alvo = this.usuarios.get(id);
    if (!alvo) return { er: ['Usuário não encontrado'] };
    try { await unwrapDek(alvo.chave, String(senhaAtual || '')); } catch { return { er: ['Senha atual incorreta'] }; }
    if (String(novaSenha || '').length < MIN_SENHA) return { er: [`A nova senha deve ter pelo menos ${MIN_SENHA} caracteres`] };
    alvo.chave = await wrapDek(this.dekBytes, novaSenha, { iteracoes: this.iteracoes });
    alvo.versaoSenha = (alvo.versaoSenha || 1) + 1;
    await this.#persistUsuario(alvo);
    return { ok: true };
  }

  // -----------------------------------------------------------------------
  // Dataset load/persist with field encryption
  // -----------------------------------------------------------------------
  async #packFiliado(f) {
    const out = clone(f);
    for (const k of ENC_FIELDS) out[k] = await encryptField(this.keys, f[k] || '');
    out.cpfHash = f.cpf ? await blindIndex(this.keys, f.cpf) : '';
    const deps = f.dependentes || [];
    out.dependentes = [];
    for (const dep of deps) {
      out.dependentes.push({ ...clone(dep), cpf: await encryptField(this.keys, dep.cpf || ''), rg: await encryptField(this.keys, dep.rg || '') });
    }
    return out;
  }

  async #unpackFiliado(doc) {
    const out = clone(doc);
    for (const k of ENC_FIELDS) out[k] = await decryptField(this.keys, doc[k] || '');
    delete out.cpfHash;
    const deps = doc.dependentes || [];
    out.dependentes = [];
    for (const dep of deps) {
      out.dependentes.push({ ...clone(dep), cpf: await decryptField(this.keys, dep.cpf || ''), rg: await decryptField(this.keys, dep.rg || '') });
    }
    return out;
  }

  async #carregarDados() {
    const [filDocs, atDocs, confDocs, impLog, catObj, audLog, snapDocs] = await Promise.all([
      this.db.getAll('filiados'), this.db.getAll('atendimentos'), this.db.getAll('conferencias'),
      this.db.get('importacoes', 'log'), this.db.get('catalogo', 'all'), this.db.get('auditoria', 'log'), this.db.getAll('snapshots')
    ]);
    this.filiados = new Map();
    for (const doc of filDocs) this.filiados.set(doc.id, await this.#unpackFiliado(doc));
    this.atendimentos = new Map((atDocs || []).map((a) => [a.id, a]));
    this.conferencias = new Map((confDocs || []).map((c) => [c.id, c]));
    this.importacoes = impLog || [];
    this.catalogoDados = catObj || {};
    this.auditoria = audLog || [];
    this.snapshots = new Map((snapDocs || []).map((s) => [s.arquivo, s]));
    this.carregado = true;
    this.#syncMetaCache();
  }

  #syncMetaCache() {
    if (this.meta.ultimo_backup !== undefined) this.meta.ultimo_backup = this.meta.ultimo_backup || null;
  }

  #dataset() {
    return { filiados: [...this.filiados.values()].map((f) => clone(f)), atendimentos: [...this.atendimentos.values()].map((a) => clone(a)), importacoes: [] };
  }

  definirdataset(d) { D.definirDataset(d); return d; }

  #folhaDe(id) {
    const folha = {};
    for (const c of this.conferencias.values()) {
      if (c.filiadoId === id) folha[c.competencia] = { r: c.resultado, mot: c.motivo || '', data: c.data || '' };
    }
    return folha;
  }

  #historicoComUsuario(f) {
    return (f.historico || []).map((h) => ({ ...h, usuario: h.usuarioId ? ((this.usuarios.get(h.usuarioId) || {}).nome || '') : (h.usuario || '') }));
  }

  getFiliadoFull(id) {
    const base = this.filiados.get(id);
    if (!base) return null;
    const f = clone(base);
    f.dependentes = clone(base.dependentes || []);
    f.historico = this.#historicoComUsuario(base);
    f.folha = this.#folhaDe(id);
    f.ocorrenciasApi = clone(base.ocorrenciasApi || []);
    f.dependentes = clone(base.dependentes || []);
    return f;
  }

  async #persistFiliado(f, usuarioIdPadrao = '') {
    f.createdAt = f.createdAt || D.agoraLocal();
    f.updatedAt = new Date().toISOString();
    f.historico = (f.historico || []).map((h) => ({ ...h, usuarioId: h.usuarioId || usuarioIdPadrao || '' }));
    const packed = await this.#packFiliado(f);
    this.filiados.set(f.id, clone(f));
    await this.db.put('filiados', f.id, packed);
  }

  async persistirDataset(d, opts = {}) {
    const agora = D.agoraLocal();
    if (opts.substituirTudo) {
      this.filiados = new Map();
      this.atendimentos = new Map();
      this.conferencias = new Map();
      await Promise.all([this.db.clear('filiados'), this.db.clear('atendimentos'), this.db.clear('conferencias')]);
      for (const f of d.filiados) {
        await this.#persistFiliado(clone(f), opts.usuarioId);
        for (const [comp, z] of Object.entries(f.folha || {})) {
          const rec = { id: `${f.id}|${comp}`, filiadoId: f.id, competencia: comp, resultado: z.r === 'nao' ? 'nao' : 'ok', motivo: z.mot || '', data: z.data || '', statusAnterior: '', competenciaAnterior: '', motivoAnterior: '', dataConfAnterior: '', folhaAnterior: null, histLen: 0 };
          this.conferencias.set(rec.id, rec);
          await this.db.put('conferencias', rec.id, rec);
        }
      }
      for (const a of d.atendimentos || []) {
        const rec = { ...clone(a), createdAt: a.createdAt || agora, updatedAt: a.updatedAt || new Date().toISOString() };
        this.atendimentos.set(rec.id, rec);
        await this.db.put('atendimentos', rec.id, rec);
      }
      return;
    }
    const criados = new Set(opts.criados || []);
    const tocados = new Set(opts.tocados || []);
    for (const f of d.filiados) {
      if (criados.has(f.id) || tocados.has(f.id)) await this.#persistFiliado(f, opts.usuarioId);
    }
    for (const a of d.atendimentos || []) {
      if (a._novo) {
        const rec = { ...clone(a), createdAt: agora, updatedAt: new Date().toISOString() };
        delete rec._novo;
        this.atendimentos.set(rec.id, rec);
        await this.db.put('atendimentos', rec.id, rec);
      }
    }
  }

  carregarDataset() {
    return this.#dataset();
  }

  // -----------------------------------------------------------------------
  // Filiado CRUD
  // -----------------------------------------------------------------------
  #valoresCampo(k) {
    const m = new Map();
    for (const f of this.filiados.values()) {
      const v = f[k];
      if (v) m.set(v, (m.get(v) || 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([v]) => v).slice(0, 500);
  }

  catalogo() {
    const out = {};
    for (const k of D.CATALOGO) out[k] = this.#valoresCampo(k).slice(0, 300);
    return out;
  }

  findDuplicateMatricula(matricula, id) {
    const key = D.chMat(matricula);
    if (!key) return null;
    for (const f of this.filiados.values()) {
      if (f.id !== id && f.matricula && D.chMat(f.matricula) === key) return { id: f.id, name: f.name };
    }
    return null;
  }

  async findDuplicateCpf(cpf, id) {
    const dg = String(cpf || '').replace(/\D/g, '');
    if (!dg) return null;
    const h = await blindIndex(this.keys, cpf);
    for (const f of this.filiados.values()) {
      if (f.id !== id && f.cpf && (await blindIndex(this.keys, f.cpf)) === h) return { id: f.id, name: f.name };
    }
    return null;
  }

  #canonFn() {
    return (k, v) => {
      if (!v || !D.CATALOGO.includes(k)) return v;
      const nv = D.norm(v);
      const ex = this.#valoresCampo(k).find((x) => D.norm(x) === nv);
      return ex || v;
    };
  }

  async createFiliado(payload, { usuarioId = '' } = {}) {
    const ctx = {
      outroMatricula: payload.matricula ? this.findDuplicateMatricula(payload.matricula, null) : null,
      outroCpf: payload.cpf ? await this.findDuplicateCpf(payload.cpf, null) : null,
      canon: this.#canonFn()
    };
    const { n, er } = D.validarPayload(payload, null, ctx);
    if (er.length) return { er };
    n.id = D.uid();
    n.historico = [];
    D.reg(n, 'cadastro', 'Filiado cadastrado', 'Situação inicial: ' + n.statusFiliacao);
    await this.#persistFiliado(n, usuarioId);
    return { ok: true, id: n.id };
  }

  async updateFiliado(id, payload, { usuarioId = '' } = {}) {
    const ex = this.getFiliadoFull(id);
    if (!ex) return { er: ['Filiado não encontrado'] };
    if (payload.atualizadoEm && ex.updatedAt && payload.atualizadoEm !== ex.updatedAt) {
      return { conflito: true, updatedAt: ex.updatedAt };
    }
    const merge = {};
    for (const k of D.CAMPOS) merge[k] = payload[k] !== undefined ? payload[k] : ex[k];
    merge.dependentes = payload.dependentes !== undefined ? payload.dependentes : ex.dependentes;
    const ctx = {
      outroMatricula: merge.matricula ? this.findDuplicateMatricula(merge.matricula, id) : null,
      outroCpf: merge.cpf ? await this.findDuplicateCpf(merge.cpf, id) : null,
      canon: this.#canonFn()
    };
    const { n, er } = D.validarPayload(merge, id, ctx);
    if (er.length) return { er };
    n.id = id;
    n.historico = ex.historico || [];
    n.createdAt = ex.createdAt;
    n.ocorrenciasApi = payload.ocorrenciasApi !== undefined ? payload.ocorrenciasApi : ex.ocorrenciasApi;
    const campos = [];
    for (const k of D.CAMPOS) {
      const antes = ex[k] === true ? 1 : ex[k] === false ? 0 : ex[k];
      const depois = n[k] === true ? 1 : n[k] === false ? 0 : n[k];
      if (String(antes ?? '') !== String(depois ?? '')) campos.push(k);
    }
    if ((ex.dependentes || []).length !== (n.dependentes || []).length) campos.push('dependentes');
    if (ex.statusFiliacao !== n.statusFiliacao) {
      D.reg(n, 'situacao', `Situação alterada: ${ex.statusFiliacao} → ${n.statusFiliacao}`, n.statusFiliacao === 'Pendente' && n.motivoPendencia ? 'Motivo: ' + n.motivoPendencia : '');
    }
    await this.#persistFiliado(n, usuarioId);
    return { ok: true, id, campos };
  }

  async deleteFiliado(id) {
    this.filiados.delete(id);
    for (const [key, c] of [...this.conferencias.entries()]) {
      if (c.filiadoId === id) { this.conferencias.delete(key); await this.db.del('conferencias', key); }
    }
    await this.db.del('filiados', id);
    return { ok: true };
  }

  isDuplicateMatricula(matricula, id) {
    return this.findDuplicateMatricula(matricula, id);
  }

  // -----------------------------------------------------------------------
  // Payroll conference
  // -----------------------------------------------------------------------
  async conferirFolha(id, comp, ok, motivo = '', { usuarioId = '' } = {}) {
    const f = this.getFiliadoFull(id);
    if (!f) return { ok: false, erro: 'Filiado não encontrado' };
    const d = { filiados: [f], atendimentos: [], importacoes: [] };
    D.definirDataset(d);
    const r = D.conferirFolha(id, comp, ok, motivo);
    if (!r.ok) return r;
    const snap = r.snap;
    const competencia = D.normComp(comp);
    const rec = {
      id: `${id}|${competencia}`, filiadoId: id, competencia, resultado: ok ? 'ok' : 'nao', motivo: snap.motNovo, data: D.hojeISO(),
      statusAnterior: snap.st, competenciaAnterior: snap.comp, motivoAnterior: snap.mot, dataConfAnterior: snap.dc,
      folhaAnterior: snap.fo || null, histLen: snap.hl, usuarioId
    };
    await this.#persistFiliado(f, usuarioId);
    this.conferencias.set(rec.id, rec);
    await this.db.put('conferencias', rec.id, rec);
    return r;
  }

  async desfazerFolha(id, comp, { usuarioId = '' } = {}) {
    const f = this.getFiliadoFull(id);
    if (!f) return { ok: false, erro: 'Filiado não encontrado' };
    const competencia = D.normComp(comp);
    const row = this.conferencias.get(`${id}|${competencia}`);
    const snap = row && row.statusAnterior ? {
      st: row.statusAnterior, comp: row.competenciaAnterior, mot: row.motivoAnterior, dc: row.dataConfAnterior,
      c2: row.competencia, fo: row.folhaAnterior || null, hl: row.histLen
    } : null;
    D.definirDataset({ filiados: [f], atendimentos: [], importacoes: [] });
    const r = D.desfazerFolha(id, comp, snap);
    if (!r.ok) return r;
    await this.#persistFiliado(f, usuarioId);
    this.conferencias.delete(`${id}|${competencia}`);
    await this.db.del('conferencias', `${id}|${competencia}`);
    return r;
  }

  // -----------------------------------------------------------------------
  // Atendimentos
  // -----------------------------------------------------------------------
  validarAtendimento(p) {
    const er = [];
    if (!p.filiadoId || !this.filiados.has(p.filiadoId)) er.push('Selecione um filiado válido na lista suspensa');
    if (!String(p.name || '').trim()) er.push('Informe o assunto do atendimento');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(p.dateStart || ''))) er.push('Informe a data e hora do atendimento');
    if (p.modalidade && !D.MODAL.includes(p.modalidade)) er.push('Modalidade inválida');
    if (p.setor && !D.SETORES.includes(p.setor)) er.push('Setor inválido');
    if (p.statusAtendimento && !D.STAT_AT.includes(p.statusAtendimento)) er.push('Situação do atendimento inválida');
    if (String(p.relatoAtendimento || '').length > 4000) er.push('Relato muito longo (máximo 4000 caracteres)');
    return er;
  }

  #atendimentoComNomes(r) {
    if (!r) return null;
    const f = this.filiados.get(r.filiadoId);
    const u = this.usuarios.get(r.usuarioId);
    return { ...clone(r), filiadoName: f ? f.name : '', usuarioNome: u ? u.nome : '' };
  }

  async createAtendimento(payload, { usuarioId = '' } = {}) {
    const p = {
      id: D.uid(), filiadoId: '', name: '', modalidade: D.MODAL[0], setor: D.SETORES[0],
      dateStart: '', statusAtendimento: D.STAT_AT[1], relatoAtendimento: '', ...payload
    };
    const er = this.validarAtendimento(p);
    if (er.length) return { er };
    const rec = { ...p, usuarioId, createdAt: D.agoraLocal(), updatedAt: new Date().toISOString() };
    this.atendimentos.set(rec.id, rec);
    await this.db.put('atendimentos', rec.id, rec);
    return { ok: true, id: rec.id };
  }

  async updateAtendimento(id, payload, { usuarioId = '' } = {}) {
    const row = this.atendimentos.get(id);
    if (!row) return { er: ['Atendimento não encontrado'] };
    const p = { ...row, ...payload, id };
    const er = this.validarAtendimento(p);
    if (er.length) return { er };
    const rec = { ...p, usuarioId: usuarioId || row.usuarioId || '', createdAt: row.createdAt, updatedAt: new Date().toISOString() };
    delete rec.filiadoName; delete rec.usuarioNome;
    this.atendimentos.set(id, rec);
    await this.db.put('atendimentos', id, rec);
    return { ok: true, id };
  }

  async deleteAtendimento(id) {
    this.atendimentos.delete(id);
    await this.db.del('atendimentos', id);
    return { ok: true };
  }

  getAtendimento(id) {
    return this.#atendimentoComNomes(this.atendimentos.get(id));
  }

  agendaDoMes(mes) {
    return [...this.atendimentos.values()].filter((a) => String(a.dateStart || '').startsWith(mes))
      .sort((a, b) => String(a.dateStart).localeCompare(String(b.dateStart)))
      .map((r) => this.#atendimentoComNomes(r));
  }

  listAtendimentos({ q = '', status = '', page = 1, pageSize = 100 } = {}) {
    let arr = [...this.atendimentos.values()].map((r) => this.#atendimentoComNomes(r));
    if (status) arr = arr.filter((a) => a.statusAtendimento === status);
    if (q) {
      const nq = D.norm(q);
      arr = arr.filter((a) => D.norm(a.name).includes(nq) || D.norm(a.filiadoName).includes(nq));
    }
    arr.sort((a, b) => String(b.dateStart).localeCompare(String(a.dateStart)));
    const total = arr.length;
    const items = arr.slice((page - 1) * pageSize, page * pageSize);
    return { total, items, page, pageSize };
  }

  // -----------------------------------------------------------------------
  // Imports / Prefeitura sync
  // -----------------------------------------------------------------------
  async #logImportacao({ origem, arquivo, competencia, R, erros = [], linhas = 0, ocorrencias = 0, usuarioId = '' }) {
    const id = this.importacoes.reduce((n, x) => Math.max(n, Number(x.id) || 0), 0) + 1;
    this.importacoes.push({
      id, data: D.agoraLocal(), origem: origem || '', arquivo: arquivo || '', competencia: competencia || '',
      linhas, novos: R.novos || 0, enriquecidos: R.enriquecidos || 0, iguais: R.iguais || 0,
      saiu: R.saiu || 0, voltou: R.voltou || 0, mudancasCargo: R.mudancasCargo || 0, mudancasLotacao: R.mudancasLotacao || 0,
      ocorrencias, erros: erros.slice(0, 50)
    });
    await this.db.put('importacoes', 'log', this.importacoes);
  }

  ultimasImportacoes(n = 10) {
    return [...this.importacoes].sort((a, b) => b.id - a.id).slice(0, n).map((r) => ({ ...r }));
  }

  async importarCSV(texto, { dryRun = false, arquivo = '', usuarioId = '' } = {}) {
    const rows = D.parseCSV(String(texto));
    const header = (rows.shift() || []).map((x) => x.trim());
    if (!header.includes('name') && !header.includes('matricula')) {
      return { erro: 'Colunas “name” e “matricula” não encontradas. Baixe o modelo de importação.' };
    }
    const dataset = this.#dataset();
    const R = D.mesclarCSV(dataset, rows, header);
    if (dryRun) return { dryRun: true, R, linhas: rows.length };
    await this.criarBackupDisco('antes_importacao_csv');
    await this.persistirDataset(dataset, { tocados: R.tocados, criados: R.criados, usuarioId });
    await this.#logImportacao({ origem: 'csv', arquivo, competencia: '', R, erros: R.erros, linhas: rows.length, usuarioId });
    return { R };
  }

  async importarLinhasPrefeitura(rows, { detectarSaida = true, dryRun = false, arquivo = '', origem = 'Prefeitura', usuarioId = '' } = {}) {
    const { regs, st } = D.lerLinhas(rows || []);
    const cons = D.consolidar(regs);
    if (!cons.length) return { erro: 'Nenhum servidor encontrado: confira a coluna de nome (ServidorNome).', st };
    const competencia = (cons.find((x) => x.comp) || {}).comp || '';
    const dataset = this.#dataset();
    const R = D.mesclarBase(dataset, cons, { detectarSaida, arquivo, origem });
    if (dryRun) return { dryRun: true, R, st: { ...st, quadros: [...st.quadros] }, linhas: rows.length, competencia };
    await this.criarBackupDisco('antes_importacao_base');
    await this.persistirDataset(dataset, { tocados: R.tocados, criados: R.criados, usuarioId });
    await this.#logImportacao({ origem: origem === 'Prefeitura-API' ? 'api' : 'arquivo', arquivo, competencia, R, linhas: rows.length, usuarioId });
    return { R, st };
  }

  async aplicarSyncBundle(bundle, { dryRun = false, usuarioId = '' } = {}) {
    const { regs, st } = D.lerLinhasApi(bundle.linhasPessoais || [], bundle.exercicio, bundle.mes);
    const cons = D.consolidar(regs);
    const dataset = this.#dataset();
    const R = D.mesclarBase(dataset, cons, { detectarSaida: true, rastrearMudancasFuncionais: true, origem: 'Prefeitura-API', arquivo: 'API Transparência' });
    const ocorrencias = [
      ...(bundle.ferias || []).map((x) => D.normalizarOcorrencia(x, 'Férias')),
      ...(bundle.licencas || []).map((x) => D.normalizarOcorrencia(x, 'Licença/Afastamento')),
      ...(bundle.cessoes || []).map((x) => D.normalizarOcorrencia(x, 'Cessão'))
    ];
    const RO = D.aplicarOcorrencias(dataset, ocorrencias);
    const tocados = new Set([...R.tocados, ...RO.tocados]);
    const stOut = { ...st, quadros: [...st.quadros] };
    if (dryRun) {
      return { dryRun: true, R: { ...R, ocorrenciasRegistradas: RO.registradas }, st: stOut, competencia: bundle.competencia, linhas: (bundle.linhasPessoais || []).length, errosUpstream: bundle.erros || [] };
    }
    await this.criarBackupDisco('antes_sync_api');
    await this.persistirDataset(dataset, { tocados, criados: R.criados, usuarioId });
    await this.#salvarCatalogos(bundle);
    await this.#logImportacao({ origem: 'api', arquivo: 'API Transparência', competencia: bundle.competencia, R, erros: bundle.erros || [], linhas: (bundle.linhasPessoais || []).length, ocorrencias: RO.registradas, usuarioId });
    return { R: { ...R, ocorrenciasRegistradas: RO.registradas }, st: stOut };
  }

  async #salvarCatalogos(bundle) {
    const agora = D.agoraLocal();
    const cat = (categoria, itens, chaveFn, nomeFn, paiFn) => {
      for (const it of itens || []) {
        const chave = String(chaveFn(it) || '').trim();
        if (chave) this.catalogoDados[`${categoria}|${chave}`] = { categoria, chave, nome: String(nomeFn(it) || '').trim(), paiId: String(paiFn ? paiFn(it) || '' : ''), exercicio: bundle.exercicio || '', atualizadoEm: agora };
      }
    };
    cat('cargo', bundle.cargos, (x) => x.cd_CargoServidor ?? x.id ?? x.CargoNome, (x) => x.CargoNome ?? x.Nome);
    cat('lotacao', bundle.lotacoes, (x) => x.cd_LotacaoServidor ?? x.Id ?? x.id ?? x.Nome, (x) => x.LotacaoServidorNome ?? x.Nome ?? x.LotacaoNome);
    cat('secretaria', bundle.secretarias, (x) => x.Id ?? x.id, (x) => x.Nome ?? x.nome, () => '');
    cat('ano', bundle.anos, (x) => x.Valor ?? x.valor ?? x.Ano, (x) => x.Nome ?? x.nome ?? x.Valor);
    await this.db.put('catalogo', 'all', this.catalogoDados);
    await this.metaSet('ultima_sync', agora);
    await this.metaSet('ultima_sync_competencia', bundle.competencia || '');
  }

  ultimoCatalogo(categoria) {
    return Object.values(this.catalogoDados).filter((c) => c.categoria === categoria).sort((a, b) => a.nome.localeCompare(b.nome)).map((c) => ({ chave: c.chave, nome: c.nome }));
  }

  async registrarOcorrenciasServidor(id, { ferias = [], licencas = [] } = {}) {
    const f = this.getFiliadoFull(id);
    if (!f) return { erro: 'Filiado não encontrado' };
    const ocorrencias = [
      ...ferias.map((x) => D.normalizarOcorrencia(x, 'Férias')),
      ...licencas.map((x) => D.normalizarOcorrencia(x, 'Licença/Afastamento'))
    ];
    const temp = { filiados: [f], atendimentos: [], importacoes: [] };
    D.definirDataset(temp);
    const R = D.aplicarOcorrencias(temp, ocorrencias);
    if (R.tocados.size) await this.#persistFiliado(f, this.usuario ? this.usuario.id : '');
    return { registradas: R.registradas };
  }

  // -----------------------------------------------------------------------
  // Listings, panel, counts
  // -----------------------------------------------------------------------
  async listFiliados({ q = '', status = '', page = 1, pageSize = 100 } = {}) {
    let arr = [...this.filiados.values()];
    const filiadosIn = ['Nova filiação', 'Ativo', 'Pendente'];
    if (status === '__filiados') arr = arr.filter((f) => filiadosIn.includes(f.statusFiliacao));
    else if (status === '__saiu') arr = arr.filter((f) => f.saiuDaBase);
    else if (status === '__semaut') arr = arr.filter((f) => filiadosIn.includes(f.statusFiliacao) && !f.autorizacaoDescontoAssinada);
    else if (status) arr = arr.filter((f) => f.statusFiliacao === status);
    if (q && D.dg(q).length === 11) {
      const h = await blindIndex(this.keys, q);
      const hits = [];
      for (const f of arr) if (f.cpf && (await blindIndex(this.keys, f.cpf)) === h) hits.push(f);
      arr = hits;
    } else if (q) {
      const nq = D.norm(q);
      arr = arr.filter((f) => D.chave(f).includes(nq));
    }
    arr.sort((a, b) => D.cmpNome(a, b));
    const total = arr.length;
    const rows = arr.slice((page - 1) * pageSize, page * pageSize);
    const agora = D.agoraLocal();
    const prox = new Map();
    for (const a of this.atendimentos.values()) {
      if (a.statusAtendimento === 'Agendado' && a.dateStart >= agora) {
        if (!prox.has(a.filiadoId) || a.dateStart < prox.get(a.filiadoId)) prox.set(a.filiadoId, a.dateStart);
      }
    }
    const items = rows.map((f) => ({
      id: f.id, name: f.name, matricula: f.matricula, cpf: f.cpf, cargo: f.cargo,
      secretariaLotacao: f.secretariaLotacao, statusFiliacao: f.statusFiliacao,
      competenciaUltimoDesconto: f.competenciaUltimoDesconto, saiuDaBase: f.saiuDaBase || '', proxAg: prox.get(f.id) || ''
    }));
    return { total, items, page, pageSize };
  }

  painel(comp, hoje, agora) {
    const filiados = [...this.filiados.values()].map((f) => ({ ...clone(f), folha: this.#folhaDe(f.id) }));
    const afastadas = new Set();
    for (const f of this.filiados.values()) {
      for (const oc of f.ocorrenciasApi || []) {
        if (oc.inicio && oc.inicio <= hoje && (!oc.fim || oc.fim >= hoje)) afastadas.add(f.id);
      }
    }
    for (const f of filiados) if (afastadas.has(f.id)) f.ocorrenciasApi = [{ categoria: 'Férias', inicio: hoje, fim: hoje }];
    for (const f of filiados) if (!f.ocorrenciasApi) f.ocorrenciasApi = [];
    const atendimentos = [...this.atendimentos.values()].map((a) => ({ dateStart: a.dateStart, statusAtendimento: a.statusAtendimento }));
    const P = D.painelDados({ filiados, atendimentos }, hoje, agora, comp);
    const ev = [];
    for (const f of this.filiados.values()) {
      for (const h of f.historico || []) {
        if (h.tipo === 'folha' || /^Situação alterada|^Filiado cadastrado/.test(h.titulo || '')) ev.push({ d: h.data || '', t: h.titulo, id: f.id, n: f.name });
      }
    }
    for (const a of this.atendimentos.values()) {
      if (a.statusAtendimento !== 'Agendado' && a.dateStart) {
        const f = this.filiados.get(a.filiadoId);
        ev.push({ d: a.dateStart, t: 'Atendimento ' + String(a.statusAtendimento).toLowerCase() + ': ' + a.name, id: a.filiadoId, n: f ? f.name : '' });
      }
    }
    P.recentes = ev.sort((x, y) => (y.d || '').localeCompare(x.d || '')).slice(0, 7);
    const ub = this.metaGet('ultimo_backup');
    P.diasSemBackup = ub ? Math.floor((Date.now() - new Date(ub).getTime()) / 864e5) : null;
    P.ultimaImportacao = this.ultimasImportacoes(1)[0] || null;
    P.agHojeLista = this.agendaDoMes(hoje.slice(0, 7)).filter((a) => String(a.dateStart).startsWith(hoje)).map((a) => ({
      id: a.id, filiadoId: a.filiadoId, filiadoName: a.filiadoName || '', usuarioNome: a.usuarioNome || '', name: a.name, setor: a.setor, dateStart: a.dateStart, statusAtendimento: a.statusAtendimento
    }));
    return P;
  }

  contagens() {
    return {
      filiados: this.filiados.size,
      dependentes: [...this.filiados.values()].reduce((n, f) => n + (f.dependentes || []).length, 0),
      atendimentos: this.atendimentos.size,
      eventosHistorico: [...this.filiados.values()].reduce((n, f) => n + (f.historico || []).length, 0),
      ocorrencias: [...this.filiados.values()].reduce((n, f) => n + (f.ocorrenciasApi || []).length, 0),
      ultimoBackup: this.metaGet('ultimo_backup')
    };
  }

  competenciasConferidas() {
    return [...new Set([...this.conferencias.values()].map((c) => c.competencia))].sort((a, b) => b.localeCompare(a)).slice(0, 24);
  }

  conferenciaLista({ competencia, f = '', p = '', q = '' }) {
    const comp = D.normComp(competencia);
    if (!comp) return { competencia: '', items: [] };
    let arr = [...this.filiados.values()].filter((x) => !['Desligado', 'Não filiado'].includes(x.statusFiliacao));
    if (f) arr = arr.filter((x) => x.statusFiliacao === f);
    if (q) { const nq = D.norm(q); arr = arr.filter((x) => D.chave(x).includes(nq)); }
    const feitos = [...this.conferencias.values()].filter((c) => c.competencia === comp).length;
    if (p === 'conferidos') arr = arr.filter((x) => this.conferencias.has(`${x.id}|${comp}`));
    if (p === 'pendentes_conf') arr = arr.filter((x) => !this.conferencias.has(`${x.id}|${comp}`));
    arr.sort((a, b) => D.cmpNome(a, b));
    return {
      competencia: comp, feitos,
      items: arr.map((x) => {
        const c = this.conferencias.get(`${x.id}|${comp}`);
        return {
          id: x.id, name: x.name, matricula: x.matricula, cpf: x.cpf,
          statusFiliacao: x.statusFiliacao, competenciaUltimoDesconto: x.competenciaUltimoDesconto,
          marca: c ? { r: c.resultado, mot: c.motivo } : null
        };
      })
    };
  }

  // -----------------------------------------------------------------------
  // Snapshots and encrypted file backups
  // -----------------------------------------------------------------------
  async #snapshotPayload(rotulo) {
    const d = this.#dataset();
    return {
      app: 'SindiCRM', versao: D.VERSAO, rotulo: rotulo || 'snapshot', salvoEm: new Date().toISOString(),
      dados: { versao: D.VERSAO, filiados: d.filiados, atendimentos: d.atendimentos, importacoes: [] }
    };
  }

  async criarBackupDisco(rotulo) {
    if (!this.keys) throw new CryptoError('Sessão bloqueada');
    const payload = await this.#snapshotPayload(rotulo);
    const blob = await encryptPayload(this.keys, payload);
    const salvoEm = payload.salvoEm;
    const stamp = salvoEm.replace(/[:.]/g, '-');
    const slug = String(rotulo || 'snapshot').toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'snapshot';
    const arquivo = `${stamp}_${slug}.enc.json`;
    const reg = { arquivo, salvoEm: stamp, rotulo, bytes: JSON.stringify(blob).length, blob };
    this.snapshots.set(arquivo, reg);
    await this.db.put('snapshots', arquivo, reg);
    const ordenados = [...this.snapshots.keys()].sort();
    while (ordenados.length > BACKUP_RETENTION) {
      const old = ordenados.shift();
      this.snapshots.delete(old);
      await this.db.del('snapshots', old);
    }
    this.meta.ultimo_backup = salvoEm;
    await this.#gravarMeta();
    return { arquivo, salvoEm, rotulo, bytes: reg.bytes };
  }

  listarBackups() {
    return [...this.snapshots.values()].sort((a, b) => String(b.arquivo).localeCompare(String(a.arquivo)))
      .map((s) => ({ arquivo: s.arquivo, salvoEm: s.salvoEm, rotulo: s.rotulo, bytes: s.bytes }));
  }

  async #lerSnapshot(arquivo) {
    if (!arquivo || arquivo.includes('/') || arquivo.includes('\\') || arquivo.includes('..')) throw new Error('Arquivo de backup inválido');
    const reg = this.snapshots.get(arquivo);
    if (!reg) throw new Error('Snapshot não encontrado');
    const obj = await decryptPayload(this.keys, reg.blob);
    if (obj.app !== 'SindiCRM' || !obj.dados || !Array.isArray(obj.dados.filiados)) throw new Error('Backup inválido');
    return obj;
  }

  async restaurarBackup(arquivo) {
    const obj = await this.#lerSnapshot(arquivo);
    await this.criarBackupDisco('antes_restauracao');
    await this.restaurarDataset(obj.dados);
    return { ok: true, rotulo: obj.rotulo || '', salvoEm: obj.salvoEm || '' };
  }

  async exportarBackupArquivo() {
    if (!this.keys) throw new CryptoError('Sessão bloqueada');
    const d = this.#dataset();
    const payload = {
      dados: { versao: D.VERSAO, filiados: d.filiados, atendimentos: d.atendimentos },
      importacoes: this.importacoes,
      catalogo: this.catalogoDados,
      auditoria: this.auditoria,
      meta: this.meta
    };
    const enc = await encryptPayload(this.keys, payload);
    const envelope = {
      app: 'SindiCRM', formato: BACKUP_FORMAT, formatoVersao: BACKUP_FORMAT_VERSION,
      exportadoEm: new Date().toISOString(),
      usuarios: [...this.usuarios.values()].map((u) => clone(u)),
      dados: enc
    };
    await this.criarBackupDisco('exportacao_manual');
    const nome = 'sindicrm-backup-' + D.hojeISO() + '.json';
    return { nome, dados: envelope, contagem: D.cont({ filiados: d.filiados, atendimentos: d.atendimentos }) };
  }

  // Restores a complete backup file. Needs one user login+password from the
  // backup itself to unwrap its DEK, validate the payload and replace all
  // stores (users included).
  async importarBackupArquivo(envelope, { login, senha } = {}) {
    if (!isPlainObject(envelope) || envelope.app !== 'SindiCRM' || envelope.formato !== BACKUP_FORMAT) throw new Error('Arquivo de backup inválido (formato não reconhecido)');
    if (!Array.isArray(envelope.usuarios) || !envelope.usuarios.length) throw new Error('Backup sem usuários');
    const l = String(login || '').trim().toLowerCase();
    const u = envelope.usuarios.find((x) => x.login === l);
    if (!u) throw new Error('Usuário não encontrado neste backup');
    if (!u.ativo) throw new Error('Usuário inativo neste backup');
    let dek;
    try { dek = await unwrapDek(u.chave, String(senha || '')); } catch { throw new Error('Usuário ou senha inválidos para este backup'); }
    const newKeys = await deriveKeys(dek);
    // decrypt with backup keys (not necessarily the current ones)
    const oldKeys = this.keys;
    this.keys = newKeys;
    let payload;
    try {
      payload = await decryptPayload(newKeys, envelope.dados);
    } catch (e) {
      this.keys = oldKeys;
      throw e;
    }
    if (!payload || !payload.dados || !Array.isArray(payload.dados.filiados)) { this.keys = oldKeys; throw new Error('Backup inválido: dados ausentes'); }
    if (payload.dados.atendimentos && !payload.dados.atendimentos.every((a) => a && a.id)) { this.keys = oldKeys; throw new Error('Backup inválido: atendimentos corrompidos'); }

    // Replace everything atomically in memory and in IndexedDB.
    for (const s of ['meta', 'usuarios', 'filiados', 'atendimentos', 'conferencias', 'importacoes', 'catalogo', 'auditoria', 'snapshots']) await this.db.clear(s);
    this.meta = payload.meta || { schemaVersion: 1 };
    this.meta.ultimo_backup = new Date().toISOString();
    this.usuarios = new Map(envelope.usuarios.map((x) => [x.id, clone(x)]));
    this.filiados = new Map();
    this.atendimentos = new Map((payload.dados.atendimentos || []).map((a) => [a.id, clone(a)]));
    this.conferencias = new Map();
    this.importacoes = payload.importacoes || [];
    this.catalogoDados = payload.catalogo || {};
    this.auditoria = payload.auditoria || [];
    this.snapshots = new Map();
    this.keys = newKeys;
    this.dekBytes = dek;
    this.usuario = this.usuarios.get(u.id) || u;
    this.sessaoVersao = this.usuario.versaoSenha;
    this.carregado = true;

    await this.db.put('meta', 'state', this.meta);
    await this.db.putMany('usuarios', [...this.usuarios.entries()]);
    await this.db.put('importacoes', 'log', this.importacoes);
    await this.db.put('catalogo', 'all', this.catalogoDados);
    await this.db.put('auditoria', 'log', this.auditoria);
    const filiados = payload.dados.filiados.map((f) => clone(f));
    for (const f of filiados) {
      f.createdAt = f.createdAt || D.agoraLocal();
      f.updatedAt = f.updatedAt || new Date().toISOString();
      await this.#persistFiliado(f, this.usuario.id);
    }
    for (const a of this.atendimentos.values()) await this.db.put('atendimentos', a.id, a);
    const uAtual = this.usuario;
    uAtual.ultimoLogin = D.agoraLocal();
    await this.#persistUsuario(uAtual);
    await this.registrarAuditoria({ usuarioId: uAtual.id, usuarioNome: uAtual.nome, acao: 'restaurar_backup', entidade: 'backup', entidadeNome: 'arquivo' });
    return { ok: true, usuario: this.usuarioPublico(uAtual) };
  }

  exportarDataset() {
    const d = this.#dataset();
    return {
      app: 'SindiCRM', versao: D.VERSAO, exportadoEm: new Date().toISOString(), contagem: D.cont(d),
      dados: { versao: D.VERSAO, ultimoBackup: this.metaGet('ultimo_backup'), importacoes: [...this.importacoes].reverse(), filiados: d.filiados, atendimentos: d.atendimentos }
    };
  }

  async restaurarDataset(obj, { usuarioId = '' } = {}) {
    const dados = obj && obj.dados ? obj.dados : obj;
    if (!dados || !Array.isArray(dados.filiados) || !dados.filiados.every((f) => f && f.id && typeof f.name === 'string')) throw new Error('Backup inválido: estrutura não reconhecida');
    if (dados.atendimentos && !dados.atendimentos.every((a) => a && a.id)) throw new Error('Backup inválido: atendimentos corrompidos');
    const d = D.ajustarDb(clone({ filiados: dados.filiados, atendimentos: dados.atendimentos || [], importacoes: [] }));
    for (const f of d.filiados) {
      if (!D.STATUS.includes(f.statusFiliacao)) f.statusFiliacao = 'Não filiado';
      if (f.matricula) f.matricula = D.normMat(f.matricula);
    }
    await this.persistirDataset(d, { substituirTudo: true, usuarioId });
    return { ok: true, contagem: D.cont(d) };
  }

  // -----------------------------------------------------------------------
  // Audit log (append-only HMAC chain, local actors)
  // -----------------------------------------------------------------------
  async registrarAuditoria({ usuarioId = null, usuarioNome = '', acao, entidade = '', entidadeId = '', entidadeNome = '', campos = [], contexto = {}, navegador = '', resultado = 'ok' }) {
    if (!this.keys) return { ok: false };
    const anterior = this.auditoria.length ? this.auditoria[this.auditoria.length - 1].hash : '';
    const linha = {
      id: this.auditoria.length ? (Number(this.auditoria[this.auditoria.length - 1].id) || 0) + 1 : 1,
      dataHora: D.agoraLocal(),
      usuarioId: usuarioId || '', usuarioNome: String(usuarioNome || ''), acao: String(acao || ''),
      entidade: String(entidade || ''), entidadeId: String(entidadeId || ''), entidadeNome: String(entidadeNome || ''),
      campos: JSON.stringify(campos || []), contexto: JSON.stringify(contexto || {}),
      navegador: String(navegador || '').slice(0, 200), resultado: String(resultado || 'ok'), hashAnterior: anterior, hash: ''
    };
    linha.hash = await auditHmac(this.keys, this.#auditPayload(linha));
    this.auditoria.push(linha);
    await this.db.put('auditoria', 'log', this.auditoria);
    return { ok: true };
  }

  #auditPayload(linha) {
    return [linha.hashAnterior, linha.dataHora, linha.usuarioId || '', linha.usuarioNome, linha.acao, linha.entidade, linha.entidadeId, linha.entidadeNome, linha.campos, linha.contexto, linha.navegador, linha.resultado].join('|');
  }

  async verificarAuditoria() {
    if (!this.keys) return { ok: false, total: 0, quebradoEm: null };
    let anterior = '';
    for (const r of this.auditoria) {
      if (r.hashAnterior !== anterior) return { ok: false, total: this.auditoria.length, quebradoEm: r.id };
      const esperado = await auditHmac(this.keys, this.#auditPayload(r));
      if (r.hash !== esperado) return { ok: false, total: this.auditoria.length, quebradoEm: r.id };
      anterior = r.hash;
    }
    return { ok: true, total: this.auditoria.length, quebradoEm: null };
  }

  listarAuditoria({ usuario = '', acao = '', de = '', ate = '', page = 1, pageSize = 100 } = {}) {
    let arr = [...this.auditoria].reverse();
    if (usuario) arr = arr.filter((r) => r.usuarioNome === usuario);
    if (acao) arr = arr.filter((r) => r.acao === acao);
    if (de) arr = arr.filter((r) => r.dataHora >= de);
    if (ate) arr = arr.filter((r) => r.dataHora <= ate + 'Z');
    const total = arr.length;
    const items = arr.slice((page - 1) * pageSize, page * pageSize).map((r) => ({
      id: r.id, dataHora: r.dataHora, usuarioNome: r.usuarioNome, acao: r.acao, entidade: r.entidade,
      entidadeNome: r.entidadeNome, campos: JSON.parse(r.campos || '[]'), contexto: JSON.parse(r.contexto || '{}'),
      ip: '', resultado: r.resultado
    }));
    return { total, items, page, pageSize };
  }

  acoesAuditadas() {
    return [...new Set(this.auditoria.map((r) => r.acao))].sort();
  }

  exportarAuditoriaCSV({ usuario = '', acao = '', de = '', ate = '' } = {}) {
    const { items } = this.listarAuditoria({ usuario, acao, de, ate, page: 1, pageSize: 100000 });
    const cab = ['data_hora', 'usuario', 'acao', 'entidade', 'entidade_nome', 'campos', 'ip', 'resultado'];
    const linhas = [cab.join(';')];
    for (const r of items) linhas.push([r.dataHora, r.usuarioNome, r.acao, r.entidade, r.entidadeNome, (r.campos || []).join(', '), r.ip, r.resultado].map((v) => D.csvCel(v)).join(';'));
    return '\ufeff' + linhas.join('\r\n');
  }
}
