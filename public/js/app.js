import { localFetch, aceitaBroadcast } from './local-api.js';
(function () {
'use strict';
// SindiCRM PWA client - local-first UI ported from the V16 interface.
//
// Presentation only: masks, navigation, dialogs and local API consumption.
// Every dynamic node is built with createElement/textContent (no innerHTML);
// dynamic styles are applied through CSSOM. Business rules live in domain.js
// and store.js; validation/422 responses are shown verbatim.

/* global SindiTemas */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const $ = (s) => document.querySelector(s);
const fmtD = (d) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const fmtDT = (d) => (d ? fmtD(d) + ' ' + d.slice(11, 16) : '');
const fmtPct = (n, t) => (t ? (Math.round(n / t * 1000) / 10).toString().replace('.', ',') + '%' : '0%');
const fmtN = (v) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const dg = (v) => String(v || '').replace(/\D/g, '');
const maskFone = (v) => {
  const d = dg(v).slice(0, 11);
  return d.length > 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length > 6 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : d.length > 2 ? `(${d.slice(0, 2)}) ${d.slice(2)}` : d;
};
const maskCep = (v) => { const d = dg(v).slice(0, 8); return d.length > 5 ? d.slice(0, 5) + '-' + d.slice(5) : d; };
const maskCpf = (v) => dg(v).slice(0, 11).replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
const deb = (fn, ms = 150) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const hojeISO = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const agoraLocal = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
const competenciaPadrao = (h = new Date()) => {
  const d = new Date(h.getFullYear(), h.getMonth() - 1, 1);
  return String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
};
const normComp = (v) => {
  v = String(v || '').trim().replace(/^(\d{2})(\d{4})$/, '$1/$2');
  const m = v.match(/^(\d{1,2})\s*[\/.-]\s*(\d{4})$/);
  if (!m) return '';
  const mm = +m[1];
  return mm >= 1 && mm <= 12 && +m[2] >= 2000 ? String(mm).padStart(2, '0') + '/' + m[2] : '';
};
const lev = (a, b) => {
  const m = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    let p = m[0];
    m[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = m[j];
      m[j] = Math.min(m[j] + 1, m[j - 1] + 1, p + (a[i - 1] === b[j - 1] ? 0 : 1));
      p = t;
    }
  }
  return m[b.length];
};
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

// DOM builder: attributes + children, never innerHTML.
function el(tag, attrs, ...filhos) {
  const n = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'dataset') Object.assign(n.dataset, v);
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, '');
      else n.setAttribute(k, String(v));
    }
  }
  const add = (f) => {
    if (f === null || f === undefined || f === false) return;
    if (Array.isArray(f)) return f.forEach(add);
    n.append(f.nodeType ? f : document.createTextNode(String(f)));
  };
  filhos.forEach(add);
  return n;
}
const svgEl = (tag, attrs, texto) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, String(v));
  if (texto !== undefined) n.textContent = String(texto);
  return n;
};

function toast(m) {
  const t = $('#toast');
  t.textContent = m;
  t.classList.add('on');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('on'), 3200);
}

const baixar = (nome, txt, tipo) => {
  const u = URL.createObjectURL(new Blob([txt], { type: tipo }));
  const a = el('a', { href: u, download: nome });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
};
async function baixarRota(rota, nome, tipo) {
  const r = await localFetch(rota);
  if (!r.ok) { let j = null; try { j = await r.json(); } catch {} throw new Error((j && (j.erro || (j.erros && j.erros.join(' ')))) || 'Erro ' + r.status); }
  baixar(nome, await r.text(), tipo || 'text/csv');
  toast('Arquivo gerado');
}
async function pedirPersistencia() {
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch {}
}

// ---------------------------------------------------------------------------
// State + API
// ---------------------------------------------------------------------------
const S = {
  autenticado: false, needsSetup: false, csrf: '', boot: null, view: 'painel',
  eu: null, // {nome, papel}
  busca: '', filtro: '', page: 1, total: 0, itens: [],
  bA: '', fA: '', pageA: 1, itensA: [],
  agMes: null, agDia: null,
  confComp: '', confF: '', confP: '', confQ: '',
  pref: null, backupLista: [], importacoes: []
};

// Matriz de permissões da interface (o servidor reforça tudo de novo)
const PODES = {
  admin: { gravar: true, excluirFiliado: true, importar: true, backups: true, usuarios: true, auditoria: true },
  colaborador: { gravar: true, excluirFiliado: false, importar: false, backups: false, usuarios: false, auditoria: false },
  leitura: { gravar: false, excluirFiliado: false, importar: false, backups: false, usuarios: false, auditoria: false }
};
const pode = (chave) => !!(S.eu && PODES[S.eu.papel] && PODES[S.eu.papel][chave]);
const ROTULO_PAPEL = { admin: 'Administração', colaborador: 'Colaborador', leitura: 'Consulta', sistema: 'Sistema' };

async function api(rota, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (S.csrf) headers['X-CSRF-Token'] = S.csrf;
  const cfg = { method: opts.method || 'GET', headers };
  if (opts.corpo !== undefined) {
    headers['Content-Type'] = 'application/json';
    cfg.body = JSON.stringify(opts.corpo);
  }
  const r = await localFetch(rota, cfg);
  if (r.status === 401 && rota !== '/api/auth/session' && rota !== '/api/auth/login') {
    S.autenticado = false;
    render();
    throw new Error('Faça login para continuar');
  }
  let j = null;
  try { j = await r.json(); } catch { j = null; }
  if (!r.ok) {
    const e = new Error(j && (j.erro || (j.erros && j.erros.join(' '))) || 'Erro ' + r.status);
    e.status = r.status;
    e.erros = j && j.erros;
    throw e;
  }
  return j;
}

// ---------------------------------------------------------------------------
// Progresso de sincronização: leitor do stream de etapas + caixa ao vivo
// ---------------------------------------------------------------------------
async function comProgresso(rota, corpo, aoEtapa) {
  const resp = await localFetch(rota, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': S.csrf },
    body: JSON.stringify(corpo)
  });
  if (!resp.ok) {
    // Erros antes do stream (429, 422…) chegam como JSON simples
    let j = null;
    try { j = await resp.json(); } catch { j = null; }
    const e = new Error(j && (j.erro || (j.erros && j.erros.join(' '))) || 'Erro ' + resp.status);
    e.status = resp.status;
    e.erros = j && j.erros;
    throw e;
  }
  // Fallback (resposta JSON única, sem stream)
  if (!resp.body) {
    let j = null;
    try { j = await resp.json(); } catch { j = null; }
    if (j && j.etapa === 'pronto') return j.resultado;
    return j;
  }
  // ATENÇÃO: nada de resp.clone().json() aqui — clonar e ler o clone
  // bufferizaria o stream inteiro e mataria o progresso ao vivo.
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buffer = '';
  let final = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const linha = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!linha) continue;
      let ev = null;
      try { ev = JSON.parse(linha); } catch { ev = null; }
      if (!ev) continue;
      if (ev.etapa === 'pronto') { final = ev.resultado; continue; }
      if (ev.etapa === 'erro') throw new Error(ev.mensagem || 'Falha na sincronização');
      if (ev.mensagem && aoEtapa) aoEtapa(ev);
    }
  }
  return final;
}

// Caixa de etapas ao vivo: uma linha por etapa, com estado (em andamento /
// concluída / aviso). Eventos: {etapa, id, mensagem}.
function telaProgresso(container) {
  const linhas = new Map();
  const box = el('div', { class: 'prog' });
  container.replaceChildren(box);
  return (ev) => {
    if (!ev || !ev.id || !ev.mensagem) return;
    let linha = linhas.get(ev.id);
    if (!linha) {
      const icone = el('i', { class: 'pi andando' }, '◌');
      const span = el('span', {}, ev.mensagem);
      linha = { no: el('div', { class: 'prog-linha' }, icone, span), icone, span };
      linhas.set(ev.id, linha);
      box.append(linha.no);
    }
    if (ev.etapa === 'feito') { linha.icone.textContent = '✓'; linha.icone.className = 'pi feito'; }
    else if (ev.etapa === 'aviso') { linha.icone.textContent = '⚠'; linha.icone.className = 'pi aviso'; }
    else { linha.icone.textContent = '◌'; linha.icone.className = 'pi andando'; }
    linha.span.textContent = ev.mensagem;
  };
}

// ---------------------------------------------------------------------------
// Themes (CSSOM)
// ---------------------------------------------------------------------------
const lsGet = (k, d) => {
  try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; }
};
const lsSet = (k, v) => {
  try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { toast('Não foi possível guardar a preferência neste navegador.'); return false; }
};
const T = () => window.SindiTemas;
const customs = () => lsGet('sindicrm.temas', []);
const todosTemas = () => [...T().TEMAS, ...customs()];
const temaAtual = () => {
  const id = lsGet('sindicrm.tema', 'auto');
  return todosTemas().find((t) => t.id === id) || null;
};
function aplicarTema(t) {
  const st = document.documentElement.style;
  if (!t) {
    T().TOK.forEach((k) => st.removeProperty('--' + k));
    st.colorScheme = '';
    return;
  }
  const c = T().completo(t);
  c.onbad = T().onbadDe(c.bad);
  T().TOK.forEach((k) => st.setProperty('--' + k, c[k]));
  st.colorScheme = T().lum(c.bg) < .3 ? 'dark' : 'light';
}

// ---------------------------------------------------------------------------
// Confirm dialog + dirty-form guard (V13c behavior)
// ---------------------------------------------------------------------------
function confirmarAcao({ titulo = 'Confirmar ação', mensagem, txtOk = 'Confirmar', txtCancel = 'Cancelar', perigo = false }) {
  return new Promise((resolve) => {
    const d = $('#dlgConf');
    d.replaceChildren(
      el('div', { class: 'dh' }, titulo),
      el('div', { class: 'db' }, el('p', { class: 'marg-y14', style: 'white-space:pre-line' }, mensagem)),
      el('div', { class: 'df' },
        el('button', { type: 'button', class: 'btn sec', id: 'cfNo' }, txtCancel),
        el('button', { type: 'button', class: 'btn ' + (perigo ? 'bad' : ''), id: 'cfYes' }, txtOk))
    );
    let resp = false;
    const fechar = (v) => { resp = v; d.close(); };
    d.onclose = () => { d.onclose = null; resolve(resp); };
    d.oncancel = (e) => { e.preventDefault(); fechar(false); };
    $('#cfNo').onclick = () => fechar(false);
    $('#cfYes').onclick = () => fechar(true);
    d.showModal();
    $('#cfNo').focus();
  });
}

function protegerModal(dlgEl, formEl, fecharFn) {
  const tentarFechar = async () => {
    if (!formEl._sujo) { fecharFn(); return; }
    const ok = await confirmarAcao({
      titulo: 'Descartar alterações?',
      mensagem: 'Você preencheu ou alterou informações nesta janela.\nSe fechar agora, essas alterações serão perdidas.',
      txtOk: 'Descartar e fechar',
      txtCancel: 'Continuar editando',
      perigo: true
    });
    if (ok) fecharFn();
  };
  dlgEl.oncancel = (e) => { e.preventDefault(); tentarFechar(); };
  return tentarFechar;
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------
const C = () => S.boot.constantes;
const pill = (s) => el('span', { class: 'pill ' + ({ 'Nova filiação': 'Nova', 'Não compareceu': 'NaoCompareceu', 'Não filiado': 'NaoFil' }[s] || s.replace(/\s+/g, '')) }, s);
const PN_COR = { 'Ativo': 'var(--ok)', 'Nova filiação': 'var(--brand)', 'Pendente': 'var(--warn)', 'Desligado': 'var(--bad)', 'Não filiado': 'color-mix(in srgb,var(--ink2) 40%,var(--card))' };
const PN_ROT = { 'Ativo': 'Ativos', 'Nova filiação': 'Novas filiações', 'Pendente': 'Pendentes', 'Desligado': 'Desligados', 'Não filiado': 'Não filiados' };
const LB_TIPO = { cadastro: 'Cadastro', folha: 'Folha', situacao: 'Situação', cargo: 'Cargo', lotacao: 'Lotação', ocorrencia: 'Prefeitura', atend: 'Atendimento' };
const marcado = (id, texto, fn, cls = 'btn sec sm') => el('button', { type: 'button', class: cls, id: id || null, onclick: fn }, texto);

function marcarSujo(form) {
  form.addEventListener('input', (e) => { form._sujo = true; e.target.classList.remove('inv'); });
  form.addEventListener('change', (e) => { form._sujo = true; e.target.classList.remove('inv'); });
}

function errosBox(id) {
  const b = el('div', { class: 'erros', id, hidden: true });
  return b;
}
function mostrarErros(box, erros) {
  box.replaceChildren(el('b', {}, 'Corrija antes de salvar:'), el('ul', {}, erros.map((m) => el('li', {}, m))));
  box.hidden = false;
}

function linhaVazia(msg) {
  return el('div', { class: 'empty' }, msg);
}

function pagina(filaId, total, exibidos, fn) {
  if (total <= exibidos) return null;
  return el('p', { style: 'text-align:center' },
    marcado('ver-mais-' + filaId, `Mostrar mais (${total - exibidos} restantes)`, fn, 'btn sec'));
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------
function go(v) {
  if (window.TEMA_ED && v !== 'config') {
    window.TEMA_ED = null;
    aplicarTema(temaAtual());
  }
  S.view = v;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  render();
}
const VIEWS = {
  painel: vPainel, agenda: vAgenda, filiados: vFiliados, conferencia: vConf,
  atend: vAtend, prefeitura: vPref, backup: vBackup, config: vConfig,
  usuarios: vUsuarios, auditoria: vAuditoria, login: vLogin
};
function render() {
  const app = $('#app');
  app.replaceChildren();
  document.body.classList.toggle('modo-login', !S.autenticado);
  document.getElementById('nav').hidden = !S.autenticado;
  (VIEWS[S.autenticado ? S.view : 'login'] || vPainel)();
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
function vLogin() {
  const aviso = el('p', { class: 'muted', id: 'login-erro', style: 'color:var(--bad);margin:0 0 10px', hidden: true });
  const entrar = async (rota, corpo) => {
    try {
      const j = await api(rota, { method: 'POST', corpo });
      S.csrf = j.csrfToken;
      S.eu = { nome: j.nome, papel: j.papel };
      S.autenticado = true;
      S.needsSetup = false;
      await pedirPersistencia();
      await carregarBoot();
      go('painel');
    } catch (er) {
      aviso.textContent = er.message;
      aviso.hidden = false;
    }
  };
  const abrirRestaurar = () => {
    const dlg = $('#dlg');
    const erros = errosBox('rest-erros');
    const arq = el('input', { type: 'file', accept: '.json,application/json' });
    const login = el('input', { name: 'login', autocomplete: 'username', placeholder: 'Login usado no backup' });
    const senha = el('input', { type: 'password', name: 'senha', autocomplete: 'current-password', placeholder: 'Senha usada no backup' });
    const form = el('form', { novalidate: true },
      el('div', { class: 'db' }, erros,
        el('p', { class: 'muted', style: 'margin:10px 0' }, 'Escolha um arquivo de backup cifrado gerado pelo SindiCRM. O backup será validado com um usuário e senha que existiam nele; os dados atuais deste navegador (se houver) serão substituídos.'),
        el('label', { class: 'lbl-t' }, el('span', {}, 'Arquivo de backup'), arq),
        el('label', { class: 'lbl-t', style: 'margin-top:8px' }, el('span', {}, 'Login no backup'), login),
        el('label', { class: 'lbl-t', style: 'margin-top:8px' }, el('span', {}, 'Senha no backup'), senha)),
      el('div', { class: 'df' },
        marcado('rest-canc', 'Cancelar', () => dlg.close(), 'btn sec'),
        el('button', { type: 'submit', class: 'btn' }, 'Restaurar backup')));
    dlg.replaceChildren(el('div', { class: 'dh' }, 'Restaurar backup'), form);
    dlg.showModal();
    form.onsubmit = async (e) => {
      e.preventDefault();
      erros.hidden = true;
      try {
        const file = arq.files && arq.files[0];
        if (!file) throw new Error('Escolha o arquivo de backup');
        let j;
        try { j = JSON.parse(await file.text()); } catch { throw new Error('Arquivo inválido (não é JSON)'); }
        const r = await api('/api/auth/restaurar', { method: 'POST', corpo: { backup: j, login: login.value, senha: senha.value } });
        dlg.close();
        S.csrf = r.csrfToken;
        S.eu = { nome: r.nome, papel: r.papel };
        S.autenticado = true;
        S.needsSetup = false;
        await pedirPersistencia();
        await carregarBoot();
        toast('Backup restaurado');
        go('painel');
      } catch (er) {
        mostrarErros(erros, er.erros || [er.message]);
      }
    };
  };

  if (S.needsSetup) {
    const nome = el('input', { id: 'nome', autocomplete: 'name', placeholder: 'Nome da administradora', value: 'Administrador' });
    const usuario = el('input', { id: 'usuario', autocomplete: 'username', placeholder: 'Login (ex.: admin)', value: 'admin', autocapitalize: 'none' });
    const senha = el('input', { type: 'password', id: 'senha', autocomplete: 'new-password', placeholder: 'Senha (mínimo 8 caracteres)' });
    const senha2 = el('input', { type: 'password', id: 'senha2', autocomplete: 'new-password', placeholder: 'Repetir a senha' });
    const form = el('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (senha.value !== senha2.value) { aviso.textContent = 'As senhas não conferem'; aviso.hidden = false; return; }
        await entrar('/api/auth/setup', { nome: nome.value, login: usuario.value, senha: senha.value });
      }
    },
      el('h2', {}, 'SindiCRM'),
      el('p', { class: 'sub' }, 'Primeiro acesso neste computador. Crie a senha da administração; os dados ficarão salvos e criptografados apenas neste navegador.'),
      aviso,
      el('label', { class: 'lbl-t' }, el('span', {}, 'Seu nome'), nome),
      el('label', { class: 'lbl-t', style: 'margin-top:8px' }, el('span', {}, 'Usuário'), usuario),
      el('label', { class: 'lbl-t', style: 'margin-top:8px' }, el('span', {}, 'Senha'), senha),
      el('label', { class: 'lbl-t', style: 'margin-top:8px' }, el('span', {}, 'Repetir senha'), senha2),
      el('div', { class: 'row', style: 'margin-top:12px' }, el('button', { class: 'btn', type: 'submit' }, 'Criar administração e entrar')),
      el('p', { class: 'muted', style: 'margin-top:14px;font-size:12px' }, 'Guarde esta senha: sem ela os dados não podem ser recuperados. Depois faça o primeiro backup em “Backup e dados”.'),
      el('div', { class: 'row', style: 'margin-top:10px' }, marcado('rest-backup', 'Restaurar backup de outro computador', abrirRestaurar, 'btn sec sm')));
    $('#app').append(el('div', { class: 'login-wrap' }, el('div', { class: 'card login-card' }, form)));
    nome.focus();
    return;
  }

  const usuario = el('input', { id: 'usuario', autocomplete: 'username', placeholder: 'Seu usuário', autocapitalize: 'none' });
  const senha = el('input', { type: 'password', id: 'senha', autocomplete: 'current-password', placeholder: 'Senha de acesso' });
  const form = el('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      await entrar('/api/auth/login', { login: usuario.value, senha: senha.value });
    }
  },
  el('h2', {}, 'SindiCRM'),
  el('p', { class: 'sub' }, 'Acesso restrito. Os dados ficam criptografados apenas neste computador.'),
  aviso,
  el('label', { class: 'lbl-t' }, el('span', {}, 'Usuário'), usuario),
  el('label', { class: 'lbl-t', style: 'margin-top:8px' }, el('span', {}, 'Senha'), senha),
  el('div', { class: 'row', style: 'margin-top:12px' }, el('button', { class: 'btn', type: 'submit' }, 'Entrar')),
  el('div', { class: 'row', style: 'margin-top:10px' }, marcado('rest-backup', 'Restaurar backup de outro computador', abrirRestaurar, 'btn sec sm')),
  el('p', { class: 'muted', style: 'margin-top:14px;font-size:12px' }, 'Cada colaborador usa o próprio usuário — todas as ações ficam registradas na auditoria.'));
  $('#app').append(el('div', { class: 'login-wrap' }, el('div', { class: 'card login-card' }, form)));
  usuario.focus();
}

// ---------------------------------------------------------------------------
// Painel (dashboard)
// ---------------------------------------------------------------------------
function pnAnel(P) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = svgEl('svg', { viewBox: '0 0 140 140', class: 'pn-ring', role: 'img', 'aria-label': 'Taxa de filiação: ' + fmtPct(P.filiados, P.total) });
  svg.append(svgEl('circle', { cx: 70, cy: 70, r: 52, fill: 'none', stroke: 'var(--line)', 'stroke-width': 16 }));
  const CIRC = 326.73;
  let off = 0;
  if (P.total) {
    for (const s of ['Ativo', 'Nova filiação', 'Pendente']) {
      const l = CIRC * P[s] / P.total;
      const arc = svgEl('circle', { cx: 70, cy: 70, r: 52, fill: 'none', stroke: PN_COR[s], 'stroke-width': 16, 'stroke-dasharray': `${l.toFixed(2)} ${(CIRC - l).toFixed(2)}`, 'stroke-dashoffset': (-off).toFixed(2), transform: 'rotate(-90 70 70)' });
      arc.append(svgEl('title', {}, `${PN_ROT[s]}: ${P[s]}`));
      svg.append(arc);
      off += l;
    }
  }
  svg.append(svgEl('text', { x: 70, y: 70, 'text-anchor': 'middle', class: 'pn-pct' }, fmtPct(P.filiados, P.total)));
  svg.append(svgEl('text', { x: 70, y: 90, 'text-anchor': 'middle', class: 'pn-pl' }, 'filiados'));
  return svg;
}

function pnLinha(cor, rot, n, t, clk) {
  const row = el(clk ? 'button' : 'div', { type: clk ? 'button' : null, class: 'pn-row' });
  const dot = el('i', { class: 'pn-dot' });
  dot.style.background = cor;
  row.append(dot, el('span', {}, rot), el('b', {}, fmtN(n)), el('em', {}, fmtPct(n, t)));
  if (clk) row.addEventListener('click', clk);
  return row;
}

function pnComp(P) {
  const r = ['Ativo', 'Nova filiação', 'Pendente', 'Desligado', 'Não filiado'];
  const bar = el('div', { class: 'pn-bar', role: 'img', 'aria-label': 'Composição da base' });
  for (const s of r) {
    if (!P[s]) continue;
    const i = el('i');
    i.style.width = (P[s] / P.total * 100) + '%';
    i.style.background = PN_COR[s];
    i.title = `${PN_ROT[s]}: ${P[s]}`;
    bar.append(i);
  }
  const leg = el('div', { class: 'pn-leg' });
  for (const s of r) leg.append(pnLinha(PN_COR[s], PN_ROT[s], P[s], P.total, () => irFiltro(s)));
  const soma = pnLinha('var(--ink)', 'Filiados (ativos + novas + pendentes)', P.filiados, P.total, () => irFiltro('__filiados'));
  soma.classList.add('pn-sum');
  leg.append(soma);
  return el('div', {}, bar, leg);
}

function pnPassos(P) {
  const p = [['Nova filiação', '1', 'Filiados aguardando o 1º desconto em folha'], ['Ativo', '2', 'Conferência de folha feita: filiação concluída'], ['Pendente', '3', 'Contribuição não descontada na folha']];
  const box = el('div', { class: 'pn-steps' });
  p.forEach(([s, n, d], i) => {
    if (i) box.append(el('span', { class: 'pn-arr', 'aria-hidden': 'true' }, '›'));
    const b = el('button', { type: 'button', class: 'pn-step', onclick: () => irFiltro(s) },
      el('span', { class: 'pn-n' }, 'ETAPA ' + n),
      el('span', { class: 'pn-sl' }, PN_ROT[s]),
      el('b', {}, fmtN(P[s])),
      el('span', { class: 'muted' }, fmtPct(P[s], P.filiados) + ' dos filiados'),
      el('span', { class: 'muted' }, d));
    b.style.setProperty('--c', PN_COR[s]);
    box.append(b);
  });
  return box;
}

function pnConf(P) {
  const c = P.conf, t = c.base || 1;
  const box = el('div', {}, el('h3', { class: 'pn-t' }, 'Conferência de folha · ' + c.comp));
  if (!c.base) return el('div', {}, box.children[0], el('p', { class: 'muted marg-0' }, 'Ainda não há filiados para conferir.'));
  const bar = el('div', { class: 'pn-bar' });
  const ok = el('i'); ok.style.width = (c.ok / t * 100) + '%'; ok.style.background = 'var(--ok)';
  const nao = el('i'); nao.style.width = (c.nao / t * 100) + '%'; nao.style.background = 'var(--warn)';
  bar.append(ok, nao);
  const leg = el('div', { class: 'pn-leg' },
    pnLinha('var(--ok)', 'Descontou', c.ok, c.base),
    pnLinha('var(--warn)', 'Não descontou', c.nao, c.base),
    pnLinha(PN_COR['Não filiado'], 'Faltam conferir', c.faltam, c.base));
  box.append(bar, leg, marcado('pn-conf-ir', c.faltam ? 'Continuar conferência' : 'Revisar conferência', () => irConf(c.faltam ? 'pendentes_conf' : ''), 'btn sm'));
  return el('div', {}, box);
}

function agItem(a) {
  return el('div', { class: 'res ag', onclick: () => editarAtend(a.id) },
    el('div', {},
      el('b', {}, (a.dateStart || '').slice(11, 16) + ' '),
      a.filiadoName || a.filiadoId,
      el('div', { class: 'muted' }, (a.name || '') + ' · ' + (a.setor || '') + (a.usuarioNome ? ' · por ' + a.usuarioNome : ''))),
    pill(a.statusAtendimento));
}

function pnAgenda(P) {
  const box = el('div', {},
    el('div', { class: 'bar', style: 'margin-bottom:8px' },
      el('h3', { class: 'pn-t', style: 'margin:0;flex:1' }, 'Atendimentos de hoje'),
      marcado('pn-agenda-abrir', 'Abrir agenda', () => go('agenda'), 'btn sec sm')));
  const l = S.boot.painel.agHojeLista || [];
  if (l.length) {
    box.append(...l.slice(0, 6).map(agItem));
    if (l.length > 6) box.append(el('p', { class: 'muted' }, `+${l.length - 6} na agenda`));
  } else box.append(el('p', { class: 'muted marg-0' }, 'Nenhum atendimento para hoje.'));
  box.append(el('div', { class: 'pn-mini' },
    el('span', {}, el('b', {}, String(P.agFuturos)), ' agendados à frente'),
    el('span', {}, el('b', {}, String(P.agSemana)), ' nos próximos 7 dias')));
  return box;
}

function pnAlertas(P) {
  const a = [];
  const it = (classe, conteudo, botao, fn) => {
    const al = el('div', { class: 'pn-al ' + classe }, el('span', {}, conteudo), marcado('al-' + a.length, botao, fn, 'btn sm sec'));
    a.push(al);
  };
  const dias = P.diasSemBackup;
  if (dias === null) it('warn', 'Você ainda não fez nenhum backup. Os dados ficam só neste servidor.', 'Fazer backup', () => go('backup'));
  else if (dias > 7) it('warn', `Último backup há ${dias} dias.`, 'Fazer backup', () => go('backup'));
  if (P.agVencidos) it('bad', el('span', {}, el('b', {}, String(P.agVencidos)), ' atendimento(s) agendado(s) já passaram e seguem sem resultado.'), 'Atualizar', irVencidos);
  if (P.foraBase) it('warn', el('span', {}, el('b', {}, String(P.foraBase)), ' cadastro(s) não constam na última base da Prefeitura' + (P.ultimaImportacao && P.ultimaImportacao.data ? ' (atualizada em ' + fmtD(P.ultimaImportacao.data) + ')' : '') + '. Pode ser exoneração, aposentadoria ou matrícula divergente.'), 'Ver cadastros', () => irFiltro('__saiu'));
  if (P.afastados) it('warn', el('span', {}, el('b', {}, String(P.afastados)), ' servidor(es) afastado(s) agora (férias ou licença registradas na API da Prefeitura).'), 'Ver painel da Prefeitura', () => go('prefeitura'));
  if (P.Pendente) it('warn', el('span', {}, el('b', {}, String(P.Pendente)), ' filiado(s) pendente(s): contribuição não descontada.'), 'Ver pendentes', () => irFiltro('Pendente'));
  if (P.conf.base && P.conf.faltam) it('info', el('span', {}, 'Conferência de ' + P.conf.comp + ': faltam ', el('b', {}, String(P.conf.faltam)), ' de ' + P.conf.base + ' filiados.'), 'Conferir', () => irConf('pendentes_conf'));
  if (P.semAut) it('info', el('span', {}, el('b', {}, String(P.semAut)), ' filiado(s) sem autorização de desconto assinada.'), 'Ver fichas', () => irFiltro('__semaut'));
  return a;
}

function pnRecentes() {
  const rec = S.boot.painel.recentes || [];
  if (!rec.length) return el('p', { class: 'muted marg-0' }, 'Conferências, mudanças de situação e atendimentos aparecem aqui.');
  return rec.map((e) => el('button', { type: 'button', class: 'pn-ev', onclick: () => abrirTL(e.id) },
    el('b', {}, e.n || ''), el('span', {}, e.t), el('em', {}, fmtDT(e.d))));
}

function pBusca(q) {
  const n = norm(q).trim(), alvo = $('#pres');
  if (!alvo) return;
  if (n.length < 2) { alvo.replaceChildren(); return; }
  api('/api/crm/filiados?q=' + encodeURIComponent(q) + '&pageSize=8').then(({ items, total }) => {
    alvo.replaceChildren();
    if (!items.length) {
      alvo.append(el('div', { class: 'empty' }, 'Nenhum servidor encontrado.', el('br'), marcado('psq-novo', 'Cadastrar novo servidor', () => editarFiliado(), 'btn sm')));
      return;
    }
    for (const f of items) {
      alvo.append(el('div', { class: 'res' },
        el('div', {},
          el('b', {}, f.name), ' ', pill(f.statusFiliacao),
          el('div', { class: 'muted' }, [
            f.matricula && 'Mat. ' + f.matricula, f.cpf && 'CPF ' + f.cpf, f.secretariaLotacao,
            f.proxAg && 'Agendado: ' + fmtDT(f.proxAg)
          ].filter(Boolean).join(' · '))),
        el('div', { class: 'row' },
          pode('gravar') ? marcado('psq-ed-' + f.id, 'Editar cadastro', () => editarFiliado(f.id)) : null,
          marcado('psq-tl-' + f.id, 'Linha do Tempo', () => abrirTL(f.id)),
          pode('gravar') ? marcado('psq-agora-' + f.id, 'Atender', () => editarAtend(null, f.id, 'agora')) : null,
          pode('gravar') ? marcado('psq-agendar-' + f.id, 'Agendar', () => editarAtend(null, f.id, 'agendar'), 'btn sec sm') : null)));
    }
    if (total > 8) alvo.append(el('p', { class: 'muted' }, `Mostrando 8 de ${total}. Digite mais letras para refinar.`));
  }).catch((e) => toast(e.message));
}

function vPainel() {
  const P = S.boot.painel;
  const hoje = S.boot.hoje;
  const ds = new Date(hoje + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const alertas = pnAlertas(P);
  const blocoAlertas = alertas.length
    ? el('div', { class: 'pn-c' }, el('h3', { class: 'pn-t' }, 'Pontos de atenção'), alertas)
    : (P.total ? el('div', { class: 'pn-c pn-ok' }, '✔ Tudo em dia: nenhum ponto de atenção no momento.') : null);
  const vazio = el('div', { class: 'pn-c' },
    el('h3', { class: 'pn-t' }, 'Primeiros passos'),
    el('p', {}, 'O painel ainda está vazio. Para começar, sincronize a base de servidores com a API da Prefeitura, importe um arquivo ou restaure um backup. Também é possível cadastrar servidores um a um.'),
    el('div', { class: 'row' },
      marcado('pz-sync', 'Sincronizar com a Prefeitura', () => go('prefeitura'), 'btn'),
      marcado('pz-bkp', 'Restaurar um backup', () => go('backup'), 'btn sec'),
      marcado('pz-novo', 'Cadastrar servidor', () => editarFiliado(), 'btn sec')));

  const cabecalho = el('div', { class: 'pn-head' },
    el('div', {}, el('h2', {}, 'Painel'), el('p', { class: 'sub', style: 'margin:0' }, ds[0].toUpperCase() + ds.slice(1))),
    el('div', { class: 'row' },
      pode('gravar') ? marcado('pn-novo', '+ Cadastrar servidor', () => editarFiliado(), 'btn') : null,
      pode('gravar') ? marcado('pn-atend', 'Registrar atendimento', () => editarAtend(), 'btn sec') : null,
      marcado('pn-conf', 'Conferir folha', () => go('conferencia'), 'btn sec'),
      pode('importar') ? marcado('pn-pref', 'Importar base', () => go('prefeitura'), 'btn sec') : null));

  const busca = el('div', { class: 'pn-c pn-busca' },
    el('input', { type: 'search', id: 'pq', placeholder: 'Buscar servidor por nome, matrícula ou CPF…', autocomplete: 'off', 'aria-label': 'Buscar servidor' }),
    el('div', { id: 'pres' }));

  const app = $('#app');
  app.append(cabecalho, busca);
  if (P.total) {
    const hero = el('div', { class: 'pn-g pn-hero' },
      el('div', { class: 'pn-c pn-taxa' },
        el('h3', { class: 'pn-t' }, 'Taxa de filiação'),
        pnAnel(P),
        el('p', { class: 'pn-cap' }, el('b', {}, fmtN(P.filiados)), ` filiados de `, el('b', {}, fmtN(P.total)), ' servidores cadastrados')),
      el('div', { class: 'pn-c' },
        el('div', { class: 'pn-tot' }, el('h3', { class: 'pn-t', style: 'margin:0' }, 'Servidores cadastrados'), el('b', { class: 'pn-big' }, fmtN(P.total))),
        pnComp(P)));
    app.append(hero,
      el('div', { class: 'pn-c' }, el('h3', { class: 'pn-t' }, 'Processo de filiação'), pnPassos(P)),
      el('div', { class: 'pn-g pn-2' }, blocoAlertas, el('div', { class: 'pn-c' }, pnAgenda(P))),
      el('div', { class: 'pn-g pn-2' },
        el('div', { class: 'pn-c' }, pnConf(P)),
        el('div', { class: 'pn-c' }, el('h3', { class: 'pn-t' }, 'Últimas movimentações'), pnRecentes())));
  } else {
    app.append(blocoAlertas || el('div', { class: 'pn-c' }), vazio);
  }
  const pq = $('#pq');
  pq.addEventListener('input', deb((e) => pBusca(e.target.value)));
  pq.focus();
}
const irFiltro = (f) => { S.filtro = f; S.busca = ''; S.page = 1; go('filiados'); };
const irConf = (p) => { S.confP = p || ''; S.confF = ''; S.confQ = ''; go('conferencia'); };
const irVencidos = () => { S.fA = 'Agendado'; S.bA = ''; S.pageA = 1; go('atend'); };

// ---------------------------------------------------------------------------
// Servidores (lista com busca/filtro/paginação no servidor)
// ---------------------------------------------------------------------------
const FILTROS_ESP = [
  ['', 'Todas as situações'],
  ['__filiados', 'Filiados (ativos + novas + pendentes)'],
  ['__saiu', 'Fora da base da Prefeitura'],
  ['__semaut', 'Filiados sem autorização assinada']
];

function vFiliados() {
  const app = $('#app');
  const sel = el('select', { id: 'fs', onchange: (e) => { S.filtro = e.target.value; S.page = 1; listaF(); } });
  for (const [v, rot] of [...FILTROS_ESP.slice(0, 1), ...C().STATUS.map((s) => [s, s]), ...FILTROS_ESP.slice(1)]) {
    const o = el('option', { value: v }, rot);
    if (S.filtro === v) o.selected = true;
    sel.append(o);
  }
  const q = el('input', { type: 'search', id: 'q', placeholder: 'Buscar servidor…', value: S.busca });
  q.addEventListener('input', deb((e) => { S.busca = e.target.value; S.page = 1; listaF(); }));
  app.append(
    el('h2', {}, 'Servidores'),
    el('p', { class: 'sub' }, 'Busque por nome, matrícula, CPF, cargo ou secretaria.'),
    el('div', { class: 'bar' }, q, sel, pode('gravar') ? marcado('fil-novo', 'Novo servidor', () => editarFiliado(), 'btn') : null),
    el('div', { id: 'lista' }));
  listaF();
}

async function listaF() {
  const alvo = $('#lista');
  if (!alvo) return;
  const j = await api(`/api/crm/filiados?q=${encodeURIComponent(S.busca)}&status=${encodeURIComponent(S.filtro)}&page=${S.page}&pageSize=100`);
  S.total = j.total;
  S.itens = j.items;
  alvo.replaceChildren();
  if (!j.items.length) {
    alvo.append(linhaVazia(S.total ? 'Nenhum servidor encontrado com esse filtro.' : 'Nenhum servidor ainda. Clique em “Novo servidor”, sincronize a base da Prefeitura ou importe um CSV em Backup e dados.'));
    return;
  }
  alvo.append(el('p', { class: 'muted', style: 'margin:0 0 8px' }, `${fmtN(j.total)} ${j.total === 1 ? 'filiado' : 'filiados'}`));
  const tb = el('table', {}, el('tr', {}, el('th', {}, 'Nome'), el('th', {}, 'Matrícula / CPF'), el('th', {}, 'Secretaria'), el('th', {}, 'Situação'), el('th', {}, 'Últ. desconto')));
  for (const f of j.items) {
    tb.append(el('tr', { class: 'click', onclick: () => (pode('gravar') ? editarFiliado(f.id) : abrirTL(f.id)) },
      el('td', {}, f.name),
      el('td', {}, [f.matricula && 'Mat. ' + f.matricula, f.cpf].filter(Boolean).join('\n') || '—'),
      el('td', {}, f.secretariaLotacao || ''),
      el('td', {}, pill(f.statusFiliacao), f.saiuDaBase ? ' ' : '', f.saiuDaBase ? el('span', { class: 'pill Pendente', title: 'Não consta na última base da Prefeitura' }, 'Fora da base') : null),
      el('td', {}, f.competenciaUltimoDesconto || '')));
  }
  alvo.append(el('div', { class: 'tw' }, tb));
  const mais = pagina('fil', j.total, S.page * 100, () => { S.page += 1; listaF(); });
  if (mais) alvo.append(mais);
}

// ---------------------------------------------------------------------------
// Ficha do filiado (form canônico gerado a partir das seções do servidor)
// ---------------------------------------------------------------------------
const PREENCHER = ['naturalidade', 'nacionalidade', 'enderecoBairro', 'enderecoCidadeUf'];
const PH = { name: 'Ex.: Maria da Silva', cpf: '000.000.000-00', rg: 'Ex.: 1234567 SSP/ES', competenciaUltimoDesconto: 'MM/AAAA', telefoneCelular: '(00) 00000-0000', enderecoCep: '00000-000', enderecoCidadeUf: 'Cidade-UF', naturalidade: 'Cidade-UF', email: 'nome@exemplo.com', enderecoNumero: 'Nº ou S/N', matricula: 'Ex.: 12345' };

function campoHTML(c, v, usados) {
  const [k, l, t, o, w, req, fmt] = c;
  const lbl = el('label', { class: w || '' });
  const topo = el('span', { class: 'lbl-t' },
    el('span', {}, l, req ? el('span', { class: 'req', title: 'Campo obrigatório' }, '*') : null),
    fmt ? el('span', { class: 'fmt' }, fmt) : null);
  if (t === 'checkbox') {
    const inp = el('input', { type: 'checkbox', name: k });
    inp.checked = !!v;
    lbl.classList.add('chk');
    lbl.append(inp, el('span', { style: 'font-weight:400' }, l));
    return lbl;
  }
  lbl.append(topo);
  if (t === 'select') {
    const sel = el('select', { name: k, required: req ? '' : null });
    for (const x of o) {
      const op = el('option', {}, x);
      if (x === v) op.selected = true;
      sel.append(op);
    }
    lbl.append(sel);
    return lbl;
  }
  const inp = el('input', { type: t, name: k, value: v ?? '' });
  const placeholder = PREENCHER.includes(k)
    ? (usados[k] && usados[k][0] ? 'Ex.: ' + usados[k][0] : k === 'nacionalidade' ? 'Ex.: Brasileira' : PH[k] || '')
    : (PH[k] || '');
  if (placeholder) inp.placeholder = placeholder;
  if (C().CATALOGO.includes(k)) inp.setAttribute('list', 'dl_' + k);
  if (k === 'cpf' || k === 'telefoneCelular' || k === 'enderecoCep') inp.setAttribute('inputmode', 'numeric');
  lbl.append(inp);
  return lbl;
}

function depLinha(d = {}) {
  const t = /^Dependente/.test(d.tipoVinculo || '') ? 'Dependente' : (d.tipoVinculo || 'Dependente');
  const linha = el('div', { class: 'dep' },
    el('input', { placeholder: 'Nome completo *', dataset: { k: 'name' }, value: d.name || '' }),
    (() => { const s = el('select', { dataset: { k: 'tipoVinculo' } }); for (const x of C().VINC) { const o = el('option', {}, x); if (x === t) o.selected = true; s.append(o); } return s; })(),
    el('input', { placeholder: 'CPF (000.000.000-00)', dataset: { k: 'cpf' }, inputmode: 'numeric', value: d.cpf || '' }),
    el('input', { placeholder: 'RG', dataset: { k: 'rg' }, value: d.rg || '' }),
    marcado('dep-x', '✕', (e) => { formAtual._sujo = true; linha.remove(); }, 'btn sm bad'));
  linha.querySelector('button').setAttribute('aria-label', 'Remover dependente');
  return linha;
}

let formAtual = null;

async function editarFiliado(id) {
  let ex = null;
  if (id) {
    const det = await api('/api/crm/filiados/' + id);
    ex = det.filiado;
    ex.dependentes = det.dependentes;
  }
  const f = ex || { statusFiliacao: 'Nova filiação', dependentes: [] };
  const dlg = $('#dlg');
  const erros = errosBox('erros');
  const conteudo = el('div', { class: 'db' },
    el('div', { class: 'req-leg' }, 'Campos marcados com ', el('span', { class: 'req' }, '*'), ' são obrigatórios.'),
    erros);
  // datalists de catálogo
  for (const k of C().CATALOGO) {
    const dl = el('datalist', { id: 'dl_' + k });
    const vals = [...new Set([...(k === 'nacionalidade' ? ['Brasileira'] : []), ...(S.boot.catalogo[k] || [])])].slice(0, 300);
    for (const v of vals) dl.append(el('option', { value: v }));
    conteudo.append(dl);
  }
  for (const [tituloSecao, campos] of C().SECOES) {
    const fs = el('fieldset', {}, el('legend', {}, tituloSecao), el('div', { class: 'g' }));
    for (const c of campos) fs.querySelector('.g').append(campoHTML(c, f[c[0]], S.boot.catalogo));
    conteudo.append(fs);
  }
  const deps = el('fieldset', {}, el('legend', {}, 'Dependentes ', el('span', { class: 'fmt' }, '(opcional)')));
  const boxDeps = el('div', { id: 'deps' });
  for (const d of f.dependentes || []) boxDeps.append(depLinha(d));
  deps.append(boxDeps, marcado('addDep', '+ Adicionar dependente', () => { formAtual._sujo = true; boxDeps.append(depLinha()); }, 'btn sec sm'));
  conteudo.append(deps);

  // A barra de ações fica DENTRO do form (como no V13c): é o que faz o botão
  // "Salvar cadastro" submeter e o Enter funcionar.
  const form = el('form', { novalidate: true }, conteudo);
  formAtual = form;
  const acoes = el('div', { class: 'df' });
  if (id && pode('excluirFiliado')) acoes.append(el('button', { type: 'button', class: 'btn bad', id: 'del', style: 'margin-right:auto' }, 'Excluir'));
  if (id) acoes.append(marcado('btnTL', 'Linha do tempo', () => fecharFichaTL(id), 'btn sec'));
  acoes.append(marcado('btnCancelFil', 'Cancelar', () => tentarFecharFicha(), 'btn sec'));
  const btnSalvar = el('button', { type: 'submit', class: 'btn' }, 'Salvar cadastro');
  acoes.append(btnSalvar);
  form.append(acoes);

  dlg.replaceChildren(el('div', { class: 'dh' }, id ? f.name : 'Novo servidor'), form);
  dlg.showModal();

  const fechar = () => dlg.close();
  const tentarFechar = protegerModal(dlg, form, fechar);

  // máscaras de digitação (UX) + normalização leve ao sair do campo
  form.addEventListener('input', (e) => {
    const t = e.target;
    form._sujo = true;
    t.classList.remove('inv');
    if (t.name === 'telefoneCelular') t.value = maskFone(t.value);
    else if (t.name === 'enderecoCep') t.value = maskCep(t.value);
    else if (t.name === 'cpf') t.value = maskCpf(t.value);
  });
  const tog = () => {
    const pendente = form.elements.statusFiliacao.value === 'Pendente';
    form.elements.motivoPendencia.closest('label').hidden = !pendente;
  };
  form.elements.statusFiliacao.onchange = tog;
  tog();

  if (id) $('#del').onclick = async () => {
    btnSalvar.disabled = true;
    try {
      const ok = await confirmarAcao({
        titulo: 'Excluir filiado?',
        mensagem: `Excluir “${f.name}” e todo o seu histórico de atendimentos?\nEssa ação não pode ser desfeita.`,
        txtOk: 'Sim, excluir filiado', txtCancel: 'Cancelar', perigo: true
      });
      if (!ok) return;
      await api('/api/crm/filiados/' + id, { method: 'DELETE' });
      fechar();
      toast('Filiado excluído');
      await carregarBoot();
      render();
    } catch (e) {
      toast(e.message);
    } finally {
      btnSalvar.disabled = false;
    }
  };

  const fecharFichaTL = async (fid) => {
    if (form._sujo) {
      const ok = await confirmarAcao({ titulo: 'Descartar alterações?', mensagem: 'Há alterações não salvas na ficha.\nDescartar e abrir a Linha do tempo?', txtOk: 'Descartar e continuar', txtCancel: 'Continuar editando', perigo: true });
      if (!ok) return;
    }
    fechar();
    abrirTL(fid);
  };
  function tentarFecharFicha() { return tentarFechar(); }

  form.onsubmit = async (e) => {
    e.preventDefault();
    if (form._enviando) return;
    form._enviando = true;
    btnSalvar.disabled = true;
    erros.hidden = true;
    try {
      const n = {};
      for (const k of C().CAMPOS) {
        const inp = form.elements[k];
        n[k] = inp.type === 'checkbox' ? inp.checked : String(inp.value ?? '').trim();
      }
      n.dependentes = [...boxDeps.children].map((row) => ({
        name: row.querySelector('[data-k=name]').value.trim(),
        tipoVinculo: row.querySelector('[data-k=tipoVinculo]').value,
        cpf: row.querySelector('[data-k=cpf]').value.trim(),
        rg: row.querySelector('[data-k=rg]').value.trim()
      })).filter((d) => d.name || d.cpf || d.rg);
      // canonização difusa (UX do V13c): sugerir grafia já existente
      for (const k of ['naturalidade', 'enderecoBairro', 'enderecoCidadeUf']) {
        const nv = norm(n[k]);
        if (nv.length >= 6 && !/\d/.test(nv)) {
          const parecido = (S.boot.catalogo[k] || []).find((x) => x !== n[k] && lev(norm(x), nv) <= 2);
          if (parecido) {
            const ok = await confirmarAcao({
              titulo: 'Padronizar nome parecido?',
              mensagem: `Você digitou “${n[k]}”, que é muito parecido com “${parecido}” já cadastrado.\n\nDeseja usar “${parecido}”?`,
              txtOk: `Usar “${parecido}”`, txtCancel: `Manter “${n[k]}”`
            });
            if (ok) n[k] = parecido;
          }
        }
      }
      if (id) await api('/api/crm/filiados/' + id, { method: 'PUT', corpo: { ...n, atualizadoEm: ex ? ex.updatedAt : undefined } });
      else await api('/api/crm/filiados', { method: 'POST', corpo: n });
      form._sujo = false;
      fechar();
      toast('Filiado salvo');
      await carregarBoot();
      render();
    } catch (er2) {
      if (er2.status === 409) {
        const recarregar = await confirmarAcao({
          titulo: 'Cadastro alterado por outro atendimento',
          mensagem: (er2.message || 'Este cadastro foi alterado por outro atendimento.') + '\n\nPara não perder o trabalho de ninguém, a ficha será recarregada com os dados mais recentes.',
          txtOk: 'Recarregar ficha', txtCancel: 'Fechar sem salvar', perigo: false
        });
        form._sujo = false;
        fechar();
        if (recarregar) await editarFiliado(id);
      } else if (er2.erros) mostrarErros(erros, er2.erros);
      else toast(er2.message);
      $('#dlg .db').scrollTop = 0;
    } finally {
      form._enviando = false;
      btnSalvar.disabled = false;
    }
  };
}

// ---------------------------------------------------------------------------
// Conferência de folha
// ---------------------------------------------------------------------------
function escolherMotivoPendencia(nome, comp) {
  return new Promise((resolve) => {
    const d = $('#dlgMot');
    const opcoes = C().MOTIVOS.slice(1);
    let escolhido = opcoes[0];
    const grade = el('div', { class: 'mot-grid' });
    const botoes = opcoes.map((m, i) => {
      const b = el('button', { type: 'button', class: 'mot-btn' + (i === 0 ? ' on' : ''), dataset: { m } },
        el('b', {}, m), el('span', {}, C().MOTIVOS_DESC[m] || ''));
      b.onclick = () => {
        botoes.forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        escolhido = m;
        boxOutro.hidden = escolhido !== 'Outro';
        if (!boxOutro.hidden) $('#motOutroTxt').focus();
      };
      grade.append(b);
      return b;
    });
    const outroTxt = el('input', { id: 'motOutroTxt', placeholder: 'Ex.: Férias, troca de matrícula, erro no banco…' });
    const boxOutro = el('div', { id: 'motOutroBox', hidden: true, style: 'margin-top:8px' },
      el('label', { style: 'font-size:13px;color:var(--ink2);display:flex;flex-direction:column;gap:4px' },
        el('span', {}, 'Especifique o motivo ', el('span', { class: 'fmt' }, '(opcional)')), outroTxt));
    const dCorpo = el('div', { class: 'db' },
      el('p', { style: 'margin:12px 0 4px' }, el('b', {}, nome), ' · Competência ', el('b', {}, comp)),
      el('p', { class: 'muted', style: 'margin:0 0 10px' }, 'Selecione o motivo para registrar na linha do tempo e marcar como Pendente:'),
      grade, boxOutro);
    const rodape = el('div', { class: 'df' },
      el('button', { type: 'button', class: 'btn sec', id: 'motCancel' }, 'Cancelar'),
      el('button', { type: 'button', class: 'btn', id: 'motOk' }, 'Confirmar pendência'));
    d.replaceChildren(el('div', { class: 'dh' }, 'Motivo de não ter descontado'), dCorpo, rodape);
    let res = null;
    const fechar = (v) => { res = v; d.close(); };
    d.onclose = () => { d.onclose = null; resolve(res); };
    d.oncancel = (e) => { e.preventDefault(); fechar(null); };
    $('#motCancel').onclick = () => fechar(null);
    $('#motOk').onclick = () => {
      if (escolhido === 'Outro') {
        const det = (outroTxt.value || '').trim();
        fechar(det ? 'Outro: ' + det : 'Outro');
      } else fechar(escolhido);
    };
    d.showModal();
  });
}

function vConf() {
  const app = $('#app');
  if (!S.confComp) S.confComp = S.boot.competenciaPadrao;
  const comp = el('input', { id: 'comp', class: 'campo-comp', value: S.confComp, placeholder: 'MM/AAAA' });
  comp.addEventListener('change', (e) => {
    const c = normComp(e.target.value);
    if (c) { S.confComp = c; e.target.value = c; confLista(); }
    else toast('Use o formato MM/AAAA, por exemplo 11/2026');
  });
  const q = el('input', { type: 'search', id: 'q', class: 'bar-fim', placeholder: 'Buscar filiado…', value: S.confQ });
  q.addEventListener('input', deb((e) => { S.confQ = e.target.value; confLista(); }));
  const cf = el('select', { id: 'cf', class: 'bar-fim', onchange: (e) => { S.confF = e.target.value; confLista(); } },
    el('option', { value: '' }, 'Todos em atividade'),
    ...['Nova filiação', 'Pendente', 'Ativo'].map((x) => { const o = el('option', {}, x); if (S.confF === x) o.selected = true; return o; }));
  const cp = el('select', { id: 'cp', class: 'bar-fim', onchange: (e) => { S.confP = e.target.value; confLista(); } },
    el('option', { value: '' }, 'Todos do lote'),
    el('option', { value: 'pendentes_conf' }, 'Faltam conferir'),
    el('option', { value: 'conferidos' }, 'Já conferidos neste lote'));
  cp.value = S.confP;
  app.append(
    el('h2', {}, 'Conferência de folha'),
    el('p', { class: 'sub' }, 'Na virada do mês, confira o repasse da folha e marque cada filiado: o desconto foi feito ou não.'),
    el('div', { class: 'bar' },
      el('label', { class: 'muted' }, 'Competência ', el('span', { class: 'fmt' }, '(MM/AAAA)'), comp),
      q, cf, cp),
    el('div', { id: 'lista' }));
  confLista();
}

async function confLista() {
  const alvo = $('#lista');
  if (!alvo) return;
  const j = await api(`/api/crm/folha/conferencia?competencia=${encodeURIComponent(S.confComp)}&f=${encodeURIComponent(S.confF)}&p=${encodeURIComponent(S.confP)}&q=${encodeURIComponent(S.confQ)}`);
  alvo.replaceChildren();
  if (!j.items.length) { alvo.append(linhaVazia('Nenhum servidor encontrado com esse filtro.')); return; }
  alvo.append(el('p', { class: 'muted', style: 'margin:0 0 8px' },
    `${j.items.length} ${j.items.length === 1 ? 'filiado exibido' : 'filiados exibidos'}`,
    j.feitos ? el('span', {}, ' · ', el('b', {}, `${j.feitos} já conferido(s) nesta competência`)) : null));
  const tb = el('table', {},
    el('colgroup', {}, el('col'), el('col', { class: 'col-auto' }), el('col', { class: 'col-auto' }), el('col', { class: 'col-auto' })),
    el('tr', {}, el('th', {}, 'Nome'), el('th', { class: 'col-nowrap' }, 'Situação'), el('th', { class: 'col-nowrap' }, 'Últ. competência'), el('th', { class: 'col-nowrap' }, 'Conferência de ' + j.competencia)));
  for (const x of j.items) {
    const tr = el('tr');
    if (x.marca) tr.classList.add('conf-feito');
    const celNome = el('td', {}, x.name, el('br'), el('span', { class: 'muted' }, [x.matricula && 'Mat. ' + x.matricula, x.cpf].filter(Boolean).join(' · ')));
    const celSit = el('td', { class: 'col-nowrap' }, pill(x.statusFiliacao));
    const celUlt = el('td', { class: 'col-nowrap' }, x.competenciaUltimoDesconto || '—');
    const celAcao = el('td', { class: 'col-nowrap' });
    if (x.marca) {
      const res = el('span', { class: 'muted conf-res' });
      res.title = x.marca.r === 'ok' ? 'Descontou' : ('Não descontou' + (x.marca.mot ? ' (' + x.marca.mot + ')' : ''));
      res.append('✔ ' + (x.marca.r === 'ok' ? 'Descontou' : 'Não descontou') + (x.marca.mot ? ' (' + x.marca.mot + ')' : ''));
      celAcao.append(el('div', { class: 'conf-acts' }, res, pode('gravar') ? marcado('desfazer-' + x.id, 'Desfazer', () => desfazerConf(x), 'btn sm sec') : null));
    } else {
      celAcao.append(el('div', { class: 'conf-acts' },
        pode('gravar') ? marcado('conf-ok-' + x.id, 'Descontou', () => conferir(x, true), 'btn sm') : el('span', { class: 'muted' }, '—'),
        pode('gravar') ? marcado('conf-nao-' + x.id, 'Não descontou', () => conferir(x, false), 'btn sm sec') : null));
    }
    tr.append(celNome, celSit, celUlt, celAcao);
    tb.append(tr);
  }
  alvo.append(el('div', { class: 'tw' }, tb));
}

async function conferir(x, ok) {
  let motivo = '';
  if (!ok && x.statusFiliacao !== 'Nova filiação') {
    motivo = await escolherMotivoPendencia(x.name, S.confComp);
    if (!motivo) return;
  }
  try {
    await api('/api/crm/folha/conferir', { method: 'POST', corpo: { filiadoId: x.id, competencia: S.confComp, ok, motivo } });
    toast(ok ? x.name + ' marcado como Ativo' : x.statusFiliacao === 'Nova filiação' ? x.name + ' segue como Nova filiação (aguardando 1º desconto)' : x.name + ' voltou para Pendente');
    await carregarBoot();
    confLista();
  } catch (e) { toast(e.erros ? e.erros.join(' ') : e.message); }
}

async function desfazerConf(x) {
  try {
    await api('/api/crm/folha/desfazer', { method: 'POST', corpo: { filiadoId: x.id, competencia: S.confComp } });
    toast('Conferência desfeita: ' + x.name);
    await carregarBoot();
    confLista();
  } catch (e) { toast(e.erros ? e.erros.join(' ') : e.message); }
}

// ---------------------------------------------------------------------------
// Atendimentos
// ---------------------------------------------------------------------------
function vAtend() {
  const app = $('#app');
  const q = el('input', { type: 'search', id: 'aq', placeholder: 'Buscar por filiado ou assunto…', value: S.bA });
  q.addEventListener('input', deb((e) => { S.bA = e.target.value; S.pageA = 1; aLista(); }));
  const sel = el('select', { id: 'as', onchange: (e) => { S.fA = e.target.value; S.pageA = 1; aLista(); } },
    el('option', { value: '' }, 'Todas as situações'),
    ...C().STAT_AT.map((x) => { const o = el('option', {}, x); if (S.fA === x) o.selected = true; return o; }));
  app.append(
    el('h2', {}, 'Atendimentos'),
    el('p', { class: 'sub' }, 'Registre o que foi feito na hora ou agende para depois.'),
    el('div', { class: 'bar' }, q, sel, pode('gravar') ? marcado('at-novo', 'Novo atendimento', () => editarAtend(), 'btn') : null),
    el('div', { id: 'alista' }));
  aLista();
}

async function aLista() {
  const alvo = $('#alista');
  if (!alvo) return;
  const j = await api(`/api/crm/atendimentos?q=${encodeURIComponent(S.bA)}&status=${encodeURIComponent(S.fA)}&page=${S.pageA}&pageSize=100`);
  alvo.replaceChildren();
  if (!j.items.length) { alvo.append(linhaVazia('Nenhum atendimento encontrado.')); return; }
  alvo.append(el('p', { class: 'muted', style: 'margin:0 0 8px' }, `${fmtN(j.total)} ${j.total === 1 ? 'atendimento' : 'atendimentos'}`));
  const tb = el('table', {}, el('tr', {}, el('th', {}, 'Data'), el('th', {}, 'Filiado'), el('th', {}, 'Assunto'), el('th', {}, 'Setor'), el('th', {}, 'Situação')));
  for (const a of j.items) {
    tb.append(el('tr', { class: 'click', onclick: () => editarAtend(a.id) }, // leitura abre somente leitura
      el('td', {}, fmtDT(a.dateStart)), el('td', {}, a.filiadoName || ''), el('td', {}, a.name + (a.usuarioNome ? ' — por ' + a.usuarioNome : '')),
      el('td', {}, a.setor || ''), el('td', {}, pill(a.statusAtendimento))));
  }
  alvo.append(el('div', { class: 'tw' }, tb));
  const mais = pagina('atend', j.total, S.pageA * 100, () => { S.pageA += 1; aLista(); });
  if (mais) alvo.append(mais);
}

// Agenda (calendário mensal). Re-render passa pelo go() para limpar a tela.
function agNav(n) {
  const [y, m] = S.agMes.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  S.agMes = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  go('agenda');
}
function agHojeBtn() { S.agMes = hojeISO().slice(0, 7); S.agDia = hojeISO(); go('agenda'); }
function agSel(d) { S.agDia = d; go('agenda'); }

async function vAgenda() {
  const hoje = hojeISO();
  if (!S.agMes) S.agMes = hoje.slice(0, 7);
  if (!S.agDia) S.agDia = hoje;
  const lista = await api('/api/crm/agenda?mes=' + S.agMes);
  const [y, m] = S.agMes.split('-').map(Number);
  const n = new Date(y, m, 0).getDate();
  const off = new Date(y, m - 1, 1).getDay();
  const por = {};
  for (const a of lista) {
    const d = (a.dateStart || '').slice(0, 10);
    (por[d] = por[d] || []).push(a);
  }
  const cal = el('div', { class: 'cal' });
  for (const x of ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']) cal.append(el('div', { class: 'cal-h' }, x));
  for (let i = 0; i < off; i++) cal.append(el('div', { class: 'cal-v' }));
  for (let dd = 1; dd <= n; dd++) {
    const iso = S.agMes + '-' + String(dd).padStart(2, '0');
    const evs = (por[iso] || []).sort((a, b) => a.dateStart < b.dateStart ? -1 : 1);
    const cel = el('button', { class: 'cal-d' + (iso === hoje ? ' hoje' : '') + (iso === S.agDia ? ' sel' : ''), 'aria-label': `Dia ${dd}, ${evs.length} atendimentos`, onclick: () => agSel(iso) });
    cel.append(el('span', { class: 'n' }, String(dd)));
    for (const a of evs.slice(0, 3)) {
      const stCls = a.statusAtendimento === 'Não compareceu' ? 'NaoCompareceu' : a.statusAtendimento;
      const nome = (a.filiadoName || '').split(' ')[0];
      cel.append(el('span', { class: 'ev ' + stCls }, a.dateStart.slice(11, 16) + ' ' + nome));
    }
    if (evs.length > 3) cel.append(el('span', { class: 'mais' }, `+${evs.length - 3} mais`));
    cal.append(cel);
  }
  const dl = (por[S.agDia] || []).sort((a, b) => a.dateStart < b.dateStart ? -1 : 1);
  const tit = new Date(S.agDia + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const dia = el('div', { class: 'card' },
    el('div', { class: 'bar', style: 'margin-bottom:6px' },
      el('h3', { style: 'margin:0;flex:1;text-transform:capitalize' }, tit),
      pode('gravar') ? marcado('ag-dia', 'Agendar neste dia', () => editarAtend(null, '', 'agendar', S.agDia), 'btn sm') : el('span')));
  if (dl.length) dl.forEach((a) => dia.append(agItem(a)));
  else dia.append(el('p', { class: 'muted marg-0' }, 'Nenhum atendimento neste dia.'));
  $('#app').replaceChildren(
    el('h2', {}, 'Agenda'),
    el('p', { class: 'sub' }, 'Atendimentos agendados e realizados, dia a dia.'),
    el('div', { class: 'bar' },
      marcado('ag-prev', '‹', () => agNav(-1), 'btn sec sm'),
      el('b', { class: 'ag-titulo' }, MESES[m - 1] + ' de ' + y),
      marcado('ag-next', '›', () => agNav(1), 'btn sec sm'),
      marcado('ag-hoje', 'Hoje', agHojeBtn, 'btn sec sm')),
    cal, dia);
}

// Combobox de filiado (busca no servidor)
function comboFiliado(form, inicial) {
  const hid = form.elements.filiadoId;
  const inp = form.elements.fbusca;
  const lst = form.querySelector('.cbl');
  const info = form.querySelector('.cbinfo');
  let sel = 0, res = [];
  const mostra = () => {
    const f = res.find((x) => x.id === hid.value);
    info.textContent = f ? [f.matricula && 'Mat. ' + f.matricula, f.cpf && 'CPF ' + f.cpf, f.secretariaLotacao, f.statusFiliacao].filter(Boolean).join(' · ') : '';
  };
  const fecha = () => { lst.hidden = true; inp.setAttribute('aria-expanded', 'false'); };
  const pick = (f) => { hid.value = f.id; inp.value = f.name; inp.classList.remove('inv'); form._sujo = true; mostra(); fecha(); };
  const marca = () => lst.querySelectorAll('.cbo[data-i]').forEach((o) => o.classList.toggle('on', +o.dataset.i === sel));
  const busca = () => {
    const n = norm(inp.value).trim();
    sel = 0;
    if (n.length < 2) {
      res = [];
      lst.replaceChildren(el('div', { class: 'cbo muted' }, 'Digite pelo menos 2 letras do nome, matrícula ou CPF'));
    } else {
      api('/api/crm/filiados?q=' + encodeURIComponent(inp.value) + '&pageSize=8').then((j) => {
        res = j.items;
        lst.replaceChildren(...(res.length ? res.map((f, i) => el('div', { class: 'cbo', role: 'option', dataset: { i: String(i) } },
          el('span', {}, el('b', {}, f.name), el('br'), el('span', { class: 'muted' }, [f.matricula && 'Mat. ' + f.matricula, f.cpf && 'CPF ' + f.cpf, f.secretariaLotacao].filter(Boolean).join(' · '))),
          pill(f.statusFiliacao))) : [el('div', { class: 'cbo muted' }, 'Nenhum filiado encontrado')]));
        lst.hidden = false;
        inp.setAttribute('aria-expanded', 'true');
        marca();
      }).catch(() => {});
      return;
    }
    lst.hidden = false;
    inp.setAttribute('aria-expanded', 'true');
    marca();
  };
  const bd = deb(busca, 100);
  inp.addEventListener('input', () => { hid.value = ''; mostra(); bd(); });
  inp.addEventListener('focus', () => { if (!hid.value) busca(); });
  inp.addEventListener('blur', fecha);
  inp.addEventListener('keydown', (e) => {
    const aberto = !lst.hidden && res.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (lst.hidden) busca();
      else if (res.length) { sel = (sel + (e.key === 'ArrowDown' ? 1 : res.length - 1)) % res.length; marca(); }
      e.preventDefault();
    } else if (e.key === 'Enter' && aberto) { e.preventDefault(); pick(res[sel]); }
    else if (e.key === 'Escape' && !lst.hidden) { e.preventDefault(); e.stopPropagation(); fecha(); }
  });
  lst.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const o = e.target.closest('[data-i]');
    if (o) pick(res[+o.dataset.i]);
  });
  if (inicial) { hid.value = inicial.id; inp.value = inicial.name; }
  mostra();
}

function editarAtend(id, fid, modo, dia) {
  const amanha = new Date(Date.now() + 864e5 - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 11) + '09:00';
  const ag = modo === 'agendar';
  const a = {
    filiadoId: fid || '', name: '', modalidade: C().MODAL[ag ? 1 : 0], setor: C().SETORES[0],
    statusAtendimento: ag ? 'Agendado' : 'Realizado', dateStart: ag ? (dia ? dia + 'T09:00' : amanha) : agoraLocal(), relatoAtendimento: ''
  };
  const dlg = $('#dlg');
  const erros = errosBox('aerros');
  const sel = (k, opcoes) => {
    const s = el('select', { name: k });
    for (const x of opcoes) { const o = el('option', {}, x); if (x === a[k]) o.selected = true; s.append(o); }
    return s;
  };
  const conteudo = el('div', { class: 'db' },
    el('div', { class: 'req-leg' }, 'Campos marcados com ', el('span', { class: 'req' }, '*'), ' são obrigatórios.'), erros,
    el('div', { class: 'g', style: 'padding-top:8px' },
      el('label', { class: 'w6 cb' },
        el('span', { class: 'lbl-t' }, el('span', {}, 'Filiado ', el('span', { class: 'req' }, '*')), el('span', { class: 'fmt' }, 'Selecione na lista')),
        el('input', { type: 'hidden', name: 'filiadoId', value: a.filiadoId }),
        el('input', { name: 'fbusca', role: 'combobox', 'aria-expanded': 'false', autocomplete: 'off', placeholder: 'Digite o nome, matrícula ou CPF…' }),
        el('div', { class: 'cbl', role: 'listbox', hidden: true }),
        el('span', { class: 'cbinfo muted' })),
      el('label', { class: 'w6' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Assunto ', el('span', { class: 'req' }, '*')), el('span', { class: 'fmt' }, 'Resumo do motivo')),
        el('input', { name: 'name', placeholder: 'Ex.: Atualização cadastral, dúvida sobre folha…', value: a.name })),
      el('label', { class: 'w3' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Modalidade')), sel('modalidade', C().MODAL)),
      el('label', { class: 'w3' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Setor')), sel('setor', C().SETORES)),
      el('label', { class: 'w3' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Data e hora ', el('span', { class: 'req' }, '*')), el('span', { class: 'fmt' }, 'DD/MM/AAAA HH:MM')),
        el('input', { type: 'datetime-local', name: 'dateStart', value: a.dateStart })),
      el('label', { class: 'w3' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Situação')), sel('statusAtendimento', C().STAT_AT)),
      el('label', { class: 'w6' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Relato do atendimento'), el('span', { class: 'fmt' }, 'Opcional')),
        el('textarea', { name: 'relatoAtendimento', placeholder: 'Descreva o que foi tratado ou combinado…' }, a.relatoAtendimento || ''))));

  // Ações dentro do form: "Salvar atendimento" submete e o Enter funciona.
  const gravavel = pode('gravar');
  const form = el('form', { novalidate: true }, conteudo);
  formAtual = form;
  const acoes = el('div', { class: 'df' });
  if (id && gravavel) acoes.append(el('button', { type: 'button', class: 'btn bad', id: 'del', style: 'margin-right:auto' }, 'Excluir'));
  if (gravavel) acoes.append(marcado('btnCancelAt', 'Cancelar', () => tentarFechar(), 'btn sec'));
  const btnSalvar = gravavel ? el('button', { type: 'submit', class: 'btn' }, 'Salvar atendimento') : null;
  if (btnSalvar) acoes.append(btnSalvar);
  else acoes.append(marcado('btnFecharAt', 'Fechar', () => { dlg.close(); voltaFicha(); }, 'btn sec'));
  form.append(acoes);

  dlg.replaceChildren(
    el('div', { class: 'dh' }, (id ? 'Atendimento' : ag ? 'Agendar atendimento' : 'Registrar atendimento') + (gravavel ? '' : ' · somente leitura')),
    form);
  dlg.showModal();
  marcarSujo(form);
  if (!gravavel) form.querySelectorAll('input, select, textarea, button[type=submit]').forEach((x) => { x.disabled = true; });

  const fechar = () => { dlg.close(); voltaFicha(); };
  const tentarFechar = protegerModal(dlg, form, fechar);
  comboFiliado(form, null);
  if (id) {
    api('/api/crm/atendimentos/' + id).then((atual) => {
      form.elements.filiadoId.value = atual.filiadoId;
      form.elements.fbusca.value = atual.filiadoName || '';
      form.elements.name.value = atual.name;
      form.elements.dateStart.value = atual.dateStart;
      form.elements.relatoAtendimento.value = atual.relatoAtendimento || '';
      for (const k of ['modalidade', 'setor', 'statusAtendimento']) form.elements[k].value = atual[k];
      comboFiliado(form, { id: atual.filiadoId, name: atual.filiadoName });
    }).catch((e) => toast(e.message));
  }
  if (id) $('#del').onclick = async () => {
    const ok = await confirmarAcao({
      titulo: 'Excluir atendimento?',
      mensagem: 'Tem certeza que deseja excluir este registro de atendimento?\nEssa ação não pode ser desfeita.',
      txtOk: 'Sim, excluir', txtCancel: 'Cancelar', perigo: true
    });
    if (!ok) return;
    try {
      await api('/api/crm/atendimentos/' + id, { method: 'DELETE' });
      dlg.close();
      toast('Atendimento excluído');
      await carregarBoot();
      render();
      voltaFicha();
    } catch (e) { toast(e.message); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (form._enviando) return;
    form._enviando = true;
    btnSalvar.disabled = true;
    erros.hidden = true;
    try {
      const elx = e.target.elements;
      const n = {};
      for (const k of ['filiadoId', 'name', 'modalidade', 'setor', 'dateStart', 'statusAtendimento', 'relatoAtendimento']) n[k] = String(elx[k].value ?? '').trim();
      if (id) await api('/api/crm/atendimentos/' + id, { method: 'PUT', corpo: n });
      else await api('/api/crm/atendimentos', { method: 'POST', corpo: n });
      form._sujo = false;
      dlg.close();
      toast('Atendimento salvo');
      await carregarBoot();
      render();
      voltaFicha();
    } catch (er) {
      if (er.erros) mostrarErros(erros, er.erros);
      else toast(er.message);
      $('#dlg .db').scrollTop = 0;
    } finally {
      form._enviando = false;
      btnSalvar.disabled = false;
    }
  };
}

// Volta para a ficha/timeline quando o atendimento foi aberto de lá
let voltaTL = null;
function irAtend(fid, aid, modo) {
  $('#dlgTL').close();
  voltaTL = fid;
  editarAtend(aid, fid, modo);
}
function voltaFicha() {
  const v = voltaTL;
  voltaTL = null;
  if (v) setTimeout(() => abrirTL(v), 0);
}

// ---------------------------------------------------------------------------
// Linha do tempo (ficha do servidor)
// ---------------------------------------------------------------------------
const LB_TIPO_DOT = { folha: 'var(--ok)', situacao: 'var(--accent)', cadastro: 'var(--ink2)', cargo: 'var(--brand)', lotacao: 'var(--brand)', ocorrencia: 'var(--accent)', atend: 'var(--brand)' };

function itemTL(e) {
  const li = el('li', { class: (e.tipo || 'atend') + (e.futuro ? ' futuro' : '') + (e.id ? ' cl' : '') });
  const dot = el('span', { class: 'dot' });
  dot.style.borderColor = LB_TIPO_DOT[e.tipo] || 'var(--brand)';
  if (e.futuro) dot.style.background = 'var(--brand)';
  const cab = el('div', { class: 'th' }, el('b', {}, e.t), e.st ? pill(e.st) : null);
  li.append(dot, cab, el('div', { class: 'muted' }, (e.lb || 'Atendimento') + ' · ' + fmtDT(e.d) + (e.usuario ? ' · por ' + e.usuario : '')));
  if (e.x) li.append(el('div', { class: 'tx' }, e.x));
  if (e.id) li.addEventListener('click', () => irAtend(e.fid, e.id));
  return li;
}

function linhaTempo(det) {
  const agora = agoraLocal();
  const evs = [
    ...det.historico.map((h) => ({ d: h.data, tipo: h.tipo, t: h.titulo, x: h.detalhe, lb: LB_TIPO[h.tipo] || 'Situação', usuario: h.usuario || '' })),
    ...det.atendimentos.map((a) => ({
      d: a.dateStart || '', tipo: 'atend', id: a.id, fid: a.filiadoId, t: a.name,
      x: [a.setor, a.modalidade].join(' · ') + (a.relatoAtendimento ? '\n' + a.relatoAtendimento : ''),
      st: a.statusAtendimento, lb: 'Atendimento', usuario: a.usuarioNome || ''
    }))
  ];
  const fut = evs.filter((e) => e.tipo === 'atend' && e.st === 'Agendado' && e.d >= agora).sort((a, b) => a.d.localeCompare(b.d));
  const pas = evs.filter((e) => !fut.includes(e)).sort((a, b) => b.d.localeCompare(a.d));
  const box = el('div');
  if (det.ocorrencias && det.ocorrencias.length) {
    const ativas = det.ocorrencias.filter((o) => o.inicio && o.inicio <= hojeISO() && (!o.fim || o.fim >= hojeISO()));
    const sit = el('div', { style: 'margin:10px 0' });
    if (det.situacaoAtual) sit.append(el('span', { class: 'sit-atual' }, '⏳ ' + det.situacaoAtual));
    if (ativas.length) {
      sit.append(el('p', { class: 'muted', style: 'margin:6px 0 0' },
        'Afastamentos ativos: ' + ativas.map((o) => `${o.categoria}${o.tipo && o.tipo !== o.categoria ? ' (' + o.tipo + ')' : ''}: ${fmtD(o.inicio)}${o.fim ? ' a ' + fmtD(o.fim) : ' (em aberto)'}`).join(' · ')));
    }
    box.append(sit);
  }
  if (fut.length) {
    box.append(el('p', { class: 'muted', style: 'margin:12px 0 0' }, 'Próximos agendamentos'));
    box.append(el('ol', { class: 'tl' }, fut.map((e) => itemTL(e))));
  }
  box.append(el('p', { class: 'muted', style: 'margin:12px 0 0' }, 'Histórico'));
  box.append(pas.length ? el('ol', { class: 'tl' }, pas.map((e) => itemTL(e)))
    : el('p', { class: 'muted' }, 'Nada registrado ainda. Atendimentos e conferências de folha aparecem aqui.'));
  return box;
}

async function abrirTL(fid) {
  let det;
  try {
    det = await api('/api/crm/filiados/' + fid);
  } catch (e) { toast(e.message); return; }
  const f = det.filiado;
  const n = det.atendimentos.length;
  const dlg = $('#dlgTL');
  dlg.replaceChildren(
    el('div', { class: 'dh' },
      el('div', { class: 'row', style: 'justify-content:space-between' }, el('span', {}, f.name), pill(f.statusFiliacao)),
      el('div', { class: 'muted', style: 'font-size:13px;margin-top:4px' },
        [f.matricula && 'Mat. ' + f.matricula, f.cpf && 'CPF ' + f.cpf, f.secretariaLotacao,
          f.competenciaUltimoDesconto && 'Último desconto: ' + f.competenciaUltimoDesconto,
          n + (n === 1 ? ' atendimento' : ' atendimentos')].filter(Boolean).join(' · ')),
      det.situacaoAtual ? el('div', { style: 'margin-top:8px' }, el('span', { class: 'sit-atual' }, '⏳ ' + det.situacaoAtual)) : null),
    el('div', { class: 'db' },
      el('div', { class: 'row marg-y14' },
        marcado('tl-agora', 'Atender agora', () => irAtend(fid, null, 'agora'), 'btn sm'),
        marcado('tl-agendar', 'Agendar atendimento', () => irAtend(fid, null, 'agendar'), 'btn sec sm'),
        f.apiServidorId ? marcado('tl-sync', 'Atualizar férias/licenças', async () => {
          try {
            const r = await api(`/api/crm/filiados/${fid}/ocorrencias/sincronizar`, { method: 'POST' });
            toast(r.registradas ? `${r.registradas} nova(s) ocorrência(s) da Prefeitura` : 'Nada novo na Prefeitura para este servidor');
            abrirTL(fid);
          } catch (e) { toast(e.message); }
        }, 'btn sec sm') : null),
      linhaTempo(det)),
    el('div', { class: 'df' },
      marcado('tl-editar', 'Editar cadastro', () => { $('#dlgTL').close(); editarFiliado(fid); }, 'btn sec'),
      marcado('tl-fechar', 'Fechar', () => $('#dlgTL').close(), 'btn')));
  if (!dlg.open) dlg.showModal();
}

// ---------------------------------------------------------------------------
// Base da Prefeitura (API principal + fallback de arquivo + log)
// ---------------------------------------------------------------------------
function resumoSync(R, st, linhas) {
  const ul = el('ul', {},
    el('li', {}, el('b', {}, String(linhas ?? '')), ' linhas lidas da base'),
    el('li', {}, el('b', {}, String(R.novos)), ' novos (entram como Não filiado)'),
    el('li', {}, el('b', {}, String(R.enriquecidos)), ' cadastros existentes serão completados (', String(R.campos || 0), ' campos vazios preenchidos)'),
    el('li', {}, el('b', {}, String(R.iguais)), ' já estavam completos'),
    R.mudancasCargo || R.mudancasLotacao ? el('li', {}, el('b', {}, String(R.mudancasCargo)), ' mudança(s) de cargo e ', el('b', {}, String(R.mudancasLotacao)), ' de lotação (registram na linha do tempo)') : null,
    R.ocorrenciasRegistradas ? el('li', {}, el('b', {}, String(R.ocorrenciasRegistradas)), ' ocorrência(s) de férias/licença/cessão registrada(s)') : null,
    el('li', {}, el('b', {}, String(R.saiu)), ' cadastros com matrícula fora da base (sinalizados, sem mudar a situação)'),
    R.voltou ? el('li', {}, el('b', {}, String(R.voltou)), ' voltaram a constar') : null,
    st && st.cpfMasc ? el('li', { class: 'muted' }, `${st.cpfMasc} linhas com CPF mascarado: CPF não é importado.`) : null,
    st && st.quadros && st.quadros.size ? el('li', { class: 'muted' }, 'Quadros sem correspondência de regime (anotados na observação): ' + [...st.quadros].join(', ') + '.') : null);
  const box = el('div', {}, el('h3', { style: 'margin-top:16px' }, 'Conferir antes de aplicar'), ul);
  if (R.conflitos && R.conflitos.length) {
    box.append(el('div', { class: 'erros' }, el('b', {}, `${R.conflitos.length} conflito(s) de CPF (mantido o cadastro atual):`),
      el('ul', {}, R.conflitos.slice(0, 5).map((x) => el('li', {}, x)))));
  }
  return box;
}

function vPref() {
  const app = $('#app');
  const compIn = el('input', { id: 'comp-sync', class: 'campo-comp', value: S.boot.competenciaPadrao, placeholder: 'MM/AAAA' });
  const prev = el('div', { id: 'pprev' });
  const prevArq = el('div', { id: 'pprev-arq' });

  // Aplicação da sincronização (fechamento sobre a área de status desta tela)
  const aplicarSync = async (exercicio, mes, btn) => {
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    const aoEtapa = telaProgresso(prev);
    try {
      const j = await comProgresso('/api/crm/importar/prefeitura', { exercicio, mes, progresso: true }, aoEtapa);
      if (!j || !j.R) throw new Error('Resposta incompleta da sincronização');
      toast(`Base atualizada: ${j.R.novos} novos, ${j.R.enriquecidos} enriquecidos${j.R.ocorrenciasRegistradas ? ', ' + j.R.ocorrenciasRegistradas + ' ocorrências' : ''}${j.errosUpstream && j.errosUpstream.length ? ' (avisos: ' + j.errosUpstream.length + ')' : ''}`);
      await carregarBoot();
      render();
    } catch (e) {
      // mantém as etapas visíveis (mostra onde parou) e avisa no toast
      toast(e.erros ? e.erros.join(' ') : e.message);
      if (btn) btn.disabled = false;
    }
  };

  const aplicarArquivo = async (btn) => {
    if (!S.pref) return;
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    prevArq.replaceChildren(el('p', { class: 'muted' }, 'Aplicando importação do arquivo…'));
    try {
      const r = await localFetch(`/api/crm/importar/arquivo?detectarSaida=${S.pref.detectarSaida ? 1 : 0}&arquivo=${encodeURIComponent(S.pref.nome)}`, {
        method: 'POST', headers: { 'X-CSRF-Token': S.csrf, 'Content-Type': 'application/octet-stream' }, body: S.pref.corpo
      });
      const j = await r.json();
      if (!r.ok) throw new Error((j.erros && j.erros.join(' ')) || 'Erro ' + r.status);
      S.pref = null;
      toast(`Base atualizada: ${j.R.novos} novos, ${j.R.enriquecidos} enriquecidos`);
      await carregarBoot();
      render();
    } catch (e) {
      prevArq.replaceChildren();
      toast(e.erros ? e.erros.join(' ') : e.message);
      if (btn) btn.disabled = false;
    }
  };

  const status = el('p', { class: 'muted' },
    S.boot.ultimaSync
      ? `Última sincronização: ${fmtDT(S.boot.ultimaSync)}${S.boot.ultimaSyncCompetencia ? ' · competência ' + S.boot.ultimaSyncCompetencia : ''}` + (S.boot.syncAuto ? ` · atualização automática a cada ${S.boot.syncAuto} min` : '')
      : 'Este navegador ainda não sincronizou com a API da Prefeitura.');

  const verificar = async () => {
    const c = normComp(compIn.value);
    if (!c) { toast('Use o formato MM/AAAA, por exemplo 10/2026'); return; }
    const [mes, exercicio] = c.split('/');
    btnVerificar.disabled = true;
    const aoEtapa = telaProgresso(prev);
    try {
      const j = await comProgresso('/api/crm/importar/prefeitura', { exercicio, mes, dryRun: true, progresso: true }, aoEtapa);
      if (!j || !j.R) throw new Error('Resposta incompleta da sincronização');
      prev.replaceChildren(resumoSync(j.R, j.st, j.linhas), el('div', { class: 'row', style: 'margin-top:10px' },
        marcado('sync-aplicar', 'Aplicar sincronização', (ev) => aplicarSync(exercicio, mes, ev && ev.currentTarget), 'btn'),
        el('span', { class: 'muted' }, 'Uma cópia de segurança é criada antes.'),
        j.errosUpstream && j.errosUpstream.length ? el('p', { class: 'muted', style: 'color:var(--warn)' }, 'Avisos da API: ' + j.errosUpstream.join('; ')) : null));
      toast(`Verificação concluída: ${j.R.novos} novo(s), ${j.R.enriquecidos} a enriquecer`);
    } catch (e) {
      toast(e.erros ? e.erros.join(' ') : e.message);
    } finally {
      btnVerificar.disabled = false;
    }
  };
  const btnVerificar = marcado('sync-verificar', 'Verificar novidades', verificar, 'btn bar-fim');

  const cardApi = el('div', { class: 'card' },
    el('h3', {}, '1. Sincronizar pela API da Prefeitura (recomendado)'),
    el('p', {}, 'A base é atualizada direto do portal da transparência, sem baixar planilha. A sincronização ', el('b', {}, 'só acrescenta'), ': nunca apaga dados já cadastrados; mudanças de cargo e lotação ficam registradas na linha do tempo, e férias/licenças entram como ocorrências.'),
    el('div', { class: 'bar' },
      el('label', { class: 'muted' }, 'Competência ', el('span', { class: 'fmt' }, '(MM/AAAA)'), compIn),
      btnVerificar),
    status, prev);

  const arquivo = el('input', { type: 'file', id: 'fp', accept: '.xlsx,.xls,.csv' });
  const fsaida = el('input', { type: 'checkbox', id: 'fsaida', checked: true, style: 'width:auto' });
  arquivo.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    prevArq.replaceChildren();
    try {
      const corpo = await file.arrayBuffer();
      const r = await localFetch(`/api/crm/importar/arquivo?dryRun=1&detectarSaida=${fsaida.checked ? 1 : 0}&arquivo=${encodeURIComponent(file.name)}`, {
        method: 'POST', headers: { 'X-CSRF-Token': S.csrf, 'Content-Type': 'application/octet-stream' }, body: corpo
      });
      const j = await r.json();
      if (!r.ok) throw new Error((j.erros && j.erros.join(' ')) || 'Erro ' + r.status);
      if (j.erro) { toast(j.erro); return; }
      S.pref = { corpo, nome: file.name, detectarSaida: fsaida.checked };
      prevArq.append(resumoSync(j.R, j.st, j.linhas), el('div', { class: 'row', style: 'margin-top:10px' },
        marcado('arq-aplicar', 'Aplicar importação', (ev) => aplicarArquivo(ev && ev.currentTarget), 'btn'),
        el('span', { class: 'muted' }, 'Uma cópia de segurança é criada antes.')));
    } catch (er) { toast(er.message); }
  });
  fsaida.addEventListener('change', () => { if (S.pref) arquivo.dispatchEvent(new Event('change')); });

  const cardArquivo = el('div', { class: 'card' },
    el('h3', {}, '2. Fallback: importar arquivo (.xlsx/.csv)'),
    el('p', {}, 'Se a API estiver indisponível, use a planilha baixada do portal. Várias linhas por servidor (rubricas) viram um cadastro por ', el('b', {}, 'matrícula'), '; dois vínculos do mesmo servidor continuam sendo dois cadastros. Novos entram como ', el('b', {}, 'Não filiado'), '; quem já existe só tem os campos vazios completados.'),
    arquivo,
    el('label', { class: 'row marg-top10' }, fsaida, el('span', {}, ' Este arquivo é a lista completa de servidores (sinalizar quem não consta mais)')),
    prevArq);

  const cardLog = el('div', { class: 'card' },
    el('h3', {}, 'Sincronizações e importações anteriores'),
    S.importacoes.length
      ? el('div', {}, S.importacoes.map((i) => el('div', { class: 'res' },
        el('div', {}, el('b', {}, fmtDT(i.data)), ' · ', i.origem === 'api' ? 'API Transparência' : i.origem, i.competencia ? ' · comp. ' + i.competencia : '',
          el('div', { class: 'muted' }, `${i.novos} novos · ${i.enriquecidos} enriquecidos · ${i.mudancasCargo || 0} cargo · ${i.mudancasLotacao || 0} lotação · ${i.ocorrencias || 0} ocorrências · ${i.saiu} fora da base · ${i.voltou} retornaram`)))).slice(0, 12))
      : el('p', { class: 'muted marg-0' }, 'Nenhuma sincronização feita ainda.'));

  app.append(el('h2', {}, 'Base da Prefeitura'),
    el('p', { class: 'sub' }, 'Mantenha a base de servidores atualizada: a API da transparência é a via principal; a planilha segue como fallback.'),
    cardApi, cardArquivo, cardLog);
}

// ---------------------------------------------------------------------------
// Backup e dados
// ---------------------------------------------------------------------------
async function vBackup() {
  const app = $('#app');
  const c = S.boot.contagens;
  app.append(
    el('h2', {}, 'Backup e dados'),
    el('p', { class: 'sub' }, 'Os dados ficam apenas neste computador, criptografados no IndexedDB. Guarde cópias do arquivo de backup em local protegido.'));

  const btnExp = marcado('exp-bkp', 'Baixar backup cifrado (.json)', async () => {
    if (btnExp.disabled) return;
    btnExp.disabled = true;
    try {
      const j = await api('/api/crm/backups/exportar', { method: 'POST' });
      baixar(j.nome, JSON.stringify(j.dados, null, 1), 'application/json');
      toast('Backup cifrado baixado — guarde em local seguro');
      await carregarBoot();
      render();
    } catch (e) {
      toast(e.message);
      btnExp.disabled = false;
    }
  }, 'btn');
  app.append(el('div', { class: 'card' },
    el('h3', {}, 'Exportar backup cifrado'),
    el('p', {}, `Gera um arquivo .json cifrado com tudo: filiados, dependentes, atendimentos, linha do tempo, usuários e auditoria. Para restaurar em outro computador será preciso informar um login e senha existentes no backup. Agora: ${c.filiados} filiados, ${c.dependentes} dependentes, ${c.atendimentos} atendimentos. ${c.ultimoBackup ? 'Último backup: ' + fmtDT(c.ultimoBackup) : 'Nenhum backup feito ainda.'}`),
    btnExp));

  app.append(el('div', { class: 'card' },
    el('h3', {}, 'Snapshots automáticos neste navegador'),
    el('p', {}, 'Antes de cada importação, sincronização ou restauração o sistema grava um snapshot criptografado no IndexedDB (mantém os 10 mais recentes). Eles não substituem o backup em arquivo.'),
    S.backupLista.length
      ? el('div', { class: 'tw' }, (() => {
        const tb = el('table', {}, el('tr', {}, el('th', {}, 'Quando'), el('th', {}, 'Rótulo'), el('th', {}, 'Tamanho'), el('th', {}, '')));
        for (const b of S.backupLista) {
          tb.append(el('tr', {},
            el('td', {}, (b.salvoEm || '').replace('T', ' ').replace('Z', '')),
            el('td', {}, b.rotulo || 'snapshot'),
            el('td', {}, Math.round(b.bytes / 1024) + ' KB'),
            el('td', {}, marcado('rest-' + b.arquivo, 'Restaurar', async () => {
              const ok = await confirmarAcao({
                titulo: 'Restaurar snapshot?',
                mensagem: `Restaurar “${b.rotulo || b.arquivo}”?\nOs dados atuais serão substituídos (um novo snapshot é criado antes).`,
                txtOk: 'Restaurar', txtCancel: 'Cancelar', perigo: true
              });
              if (!ok) return;
              try {
                await api('/api/crm/backups/restaurar', { method: 'POST', corpo: { arquivo: b.arquivo } });
                toast('Snapshot restaurado');
                await carregarBoot();
                render();
              } catch (e) { toast(e.message); }
            }, 'btn sm'))));
        }
        return tb;
      })())
      : el('p', { class: 'muted marg-0' }, 'Nenhum snapshot ainda.'),
    marcado('rest-ultimo', 'Voltar ao estado anterior (snapshot mais recente)', async () => {
      if (!S.backupLista.length) { toast('Não há snapshots guardados.'); return; }
      const b = S.backupLista[0];
      const ok = await confirmarAcao({
        titulo: 'Voltar ao estado anterior?',
        mensagem: `Restaurar o snapshot mais recente (${b.rotulo || b.arquivo}).\nO que foi feito depois dele será perdido.`,
        txtOk: 'Restaurar', txtCancel: 'Cancelar', perigo: true
      });
      if (!ok) return;
      try {
        await api('/api/crm/backups/restaurar', { method: 'POST', corpo: { arquivo: b.arquivo } });
        toast('Estado anterior restaurado');
        await carregarBoot();
        render();
      } catch (e) { toast(e.message); }
    }, 'btn sec')));

  app.append(el('div', { class: 'card' },
    el('h3', {}, 'Importar backup cifrado (.json)'),
    el('p', {}, 'Escolha um arquivo .json gerado pelo SindiCRM. Informe um login e senha que existiam no backup para validar e decifrar. Os dados atuais serão substituídos, depois de você confirmar.'),
    (() => {
      const login = el('input', { placeholder: 'Login no backup', autocomplete: 'username', style: 'margin-bottom:8px' });
      const senha = el('input', { type: 'password', placeholder: 'Senha no backup', autocomplete: 'current-password', style: 'margin-bottom:8px' });
      const fb = el('input', { type: 'file', accept: '.json,application/json' });
      fb.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          let j;
          try { j = JSON.parse(await file.text()); } catch { throw new Error('Arquivo inválido (não é JSON)'); }
          if (j.app !== 'SindiCRM' || j.formato !== 'sindicrm-pwa-backup') throw new Error('Arquivo inválido. Use um backup .json gerado por este SindiCRM.');
          if (!login.value.trim() || !senha.value) throw new Error('Informe o login e a senha usados no backup.');
          const ok = await confirmarAcao({
            titulo: 'Substituir dados atuais pelo backup?',
            mensagem: 'Os dados, usuários e auditoria deste navegador serão SUBSTITUÍDOS pelos do arquivo.\n\nA sessão passará a ser do usuário informado.',
            txtOk: 'Sim, restaurar backup', txtCancel: 'Cancelar', perigo: true
          });
          if (!ok) { fb.value = ''; return; }
          await api('/api/crm/backups/restaurar', { method: 'POST', corpo: { backup: j, login: login.value, senha: senha.value } });
          const ses = await api('/api/auth/session');
          if (ses.authenticated) { S.eu = { nome: ses.nome, papel: ses.papel }; S.autenticado = true; }
          toast('Backup importado');
          await carregarBoot();
          render();
        } catch (er) {
          toast(er.erros ? er.erros.join(' ') : er.message);
          fb.value = '';
        }
      });
      return el('div', {}, login, senha, fb);
    })()));

  app.append(el('div', { class: 'card' },
    el('h3', {}, 'Planilhas CSV'),
    el('p', {}, 'Exporte os filiados para abrir no Excel, ou importe uma lista (abaixo, em Base da Prefeitura, ou aqui). Os dependentes ficam na coluna “dependentes”, no formato Nome:Vínculo:CPF:RG, separados por “|”. O backup .json continua sendo a cópia completa (inclui atendimentos e linha do tempo).'),
    el('div', { class: 'row' },
      marcado('exp-csv', 'Exportar filiados (.csv)', () => baixarRota('/api/crm/exportar/csv', 'sindicrm-filiados-' + hojeISO() + '.csv', 'text/csv').catch((e) => toast(e.message)), 'btn sec'),
      marcado('mod-csv', 'Baixar modelo de importação', () => baixarRota('/api/crm/modelo/csv', 'modelo-filiados.csv', 'text/csv').catch((e) => toast(e.message)), 'btn sec')),
    el('p'),
    (() => {
      const fc = el('input', { type: 'file', accept: '.csv,text/csv' });
      fc.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          let texto = await file.text();
          if (texto.includes('\uFFFD')) texto = new TextDecoder('latin1').decode(new Uint8Array(await file.arrayBuffer()));
          const j = await api('/api/crm/importar/csv', { method: 'POST', corpo: { csv: texto, dryRun: true, arquivo: file.name } });
          const R = j.R;
          const ok = await confirmarAcao({
            titulo: 'Importar planilha CSV?',
            mensagem: `${j.linhas} linhas lidas.\n• ${R.novos} novos cadastros\n• ${R.atualizados} cadastros atualizados (células vazias nunca apagam dados)\n• ${R.iguais} sem mudança\n• ${R.erros.length} aviso(s)${R.erros.length ? '\n\n' + R.erros.slice(0, 8).join('\n') + (R.erros.length > 8 ? '\n…' : '') : ''}\n\nUma cópia de segurança é criada antes.`,
            txtOk: 'Importar agora', txtCancel: 'Cancelar'
          });
          fc.value = '';
          if (!ok) return;
          const fim = await api('/api/crm/importar/csv', { method: 'POST', corpo: { csv: texto, arquivo: file.name } });
          toast(`${fim.R.novos} novos, ${fim.R.atualizados} atualizados`);
          await carregarBoot();
          render();
        } catch (er) { toast(er.message); fc.value = ''; }
      });
      return fc;
    })()));
}

// ---------------------------------------------------------------------------
// Usuários (admin)
// ---------------------------------------------------------------------------
const ROTULO_PAPEL_U = { admin: 'Administração', colaborador: 'Colaborador', leitura: 'Consulta' };

async function vUsuarios() {
  const app = $('#app');
  const usuarios = await api('/api/crm/usuarios');
  app.replaceChildren(
    el('h2', {}, 'Usuários'),
    el('p', { class: 'sub' }, 'Colaboradores com acesso ao sistema. Toda ação de cada um fica registrada na auditoria.'),
    el('div', { class: 'bar' }, marcado('usr-novo', 'Novo usuário', () => dialogoUsuario(null), 'btn')));
  const tb = el('table', {}, el('tr', {}, el('th', {}, 'Nome'), el('th', {}, 'Login'), el('th', {}, 'Papel'), el('th', {}, 'Situação'), el('th', {}, 'Último acesso'), el('th', {}, '')));
  for (const u of usuarios) {
    tb.append(el('tr', {},
      el('td', {}, u.nome),
      el('td', {}, u.login),
      el('td', {}, ROTULO_PAPEL_U[u.papel] || u.papel),
      el('td', {}, el('span', { class: 'pill ' + (u.ativo ? 'Ativo' : 'Desligado') }, u.ativo ? 'Ativo' : 'Desativado')),
      el('td', {}, u.ultimoLogin ? fmtDT(u.ultimoLogin) : '—'),
      el('td', { class: 'col-nowrap' },
        marcado('usr-ed-' + u.id, 'Editar', () => dialogoUsuario(u), 'btn sm sec'),
        ' ',
        marcado('usr-senha-' + u.id, 'Redefinir senha', () => dialogoSenhaUsuario(u), 'btn sm sec'))));
  }
  app.append(el('div', { class: 'tw' }, tb));
}

function dialogoUsuario(u) {
  const dlg = $('#dlg');
  const erros = errosBox('usr-erros');
  const nome = el('input', { name: 'nome', value: u ? u.nome : '' });
  const login = el('input', { name: 'login', value: u ? u.login : '', autocomplete: 'off' });
  const papel = el('select', { name: 'papel' });
  for (const [v, rot] of [['admin', 'Administração (acesso total)'], ['colaborador', 'Colaborador (atende, edita, confere)'], ['leitura', 'Consulta (somente leitura)']]) {
    const o = el('option', { value: v }, rot);
    if (u && u.papel === v) o.selected = true;
    papel.append(o);
  }
  const ativo = el('input', { type: 'checkbox', name: 'ativo' });
  ativo.checked = !u || u.ativo;
  const senha = u ? null : el('input', { type: 'password', name: 'senha', autocomplete: 'new-password', placeholder: 'Mínimo de 8 caracteres' });
  const conteudo = el('div', { class: 'db' },
    erros,
    el('div', { class: 'g', style: 'padding-top:8px' },
      el('label', { class: 'w4' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Nome completo'))), nome),
    el('label', { class: 'w2', style: 'grid-column:span 2' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Login')), login),
    el('label', { class: 'w3' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Papel')), papel),
    el('label', { class: 'chk' }, ativo, el('span', {}, 'Ativo (pode entrar)')));
  if (senha) conteudo.append(el('div', { class: 'g' }, el('label', { class: 'w3' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Senha inicial'), el('span', { class: 'req' }, '*')), senha)));
  const form = el('form', { novalidate: true }, conteudo, el('div', { class: 'df' },
    marcado('usr-canc', 'Cancelar', () => dlg.close(), 'btn sec'),
    el('button', { type: 'submit', class: 'btn' }, u ? 'Salvar alterações' : 'Criar usuário')));
  dlg.replaceChildren(el('div', { class: 'dh' }, u ? 'Editar usuário' : 'Novo usuário'), form);
  dlg.showModal();
  marcarSujo(form);
  form.onsubmit = async (e) => {
    e.preventDefault();
    erros.hidden = true;
    const corpo = { nome: nome.value, login: login.value, papel: papel.value, ativo: ativo.checked };
    if (senha) corpo.senha = senha.value;
    try {
      if (u) await api('/api/crm/usuarios/' + u.id, { method: 'PUT', corpo });
      else await api('/api/crm/usuarios', { method: 'POST', corpo });
      form._sujo = false;
      dlg.close();
      toast(u ? 'Usuário atualizado' : 'Usuário criado');
      vUsuarios();
    } catch (er2) {
      if (er2.erros) mostrarErros(erros, er2.erros);
      else toast(er2.message);
    }
  };
}

function dialogoSenhaUsuario(u) {
  const dlg = $('#dlg');
  const erros = errosBox('usr-senha-erros');
  const senha = el('input', { type: 'password', name: 'senha', autocomplete: 'new-password', placeholder: 'Nova senha (mínimo 8 caracteres)' });
  const form = el('form', { novalidate: true },
    el('div', { class: 'db' },
      erros,
      el('p', { class: 'muted', style: 'margin:10px 0' }, 'Defina uma nova senha para ', el('b', {}, u.nome), '. As sessões abertas dessa pessoa são encerradas.'),
      el('label', { class: 'lbl-t' }, el('span', {}, 'Nova senha'), senha)),
    el('div', { class: 'df' },
      marcado('usr-senha-canc', 'Cancelar', () => dlg.close(), 'btn sec'),
      el('button', { type: 'submit', class: 'btn' }, 'Redefinir senha')));
  dlg.replaceChildren(el('div', { class: 'dh' }, 'Redefinir senha'), form);
  dlg.showModal();
  form.onsubmit = async (e) => {
    e.preventDefault();
    erros.hidden = true;
    try {
      await api('/api/crm/usuarios/' + u.id + '/senha', { method: 'PUT', corpo: { senha: senha.value } });
      form._sujo = false;
      dlg.close();
      toast('Senha redefinida');
      vUsuarios();
    } catch (er) {
      if (er.erros) mostrarErros(erros, er.erros);
      else toast(er.message);
    }
  };
}

// ---------------------------------------------------------------------------
// Auditoria (admin)
// ---------------------------------------------------------------------------
const S_AUD = { usuario: '', acao: '', de: '', ate: '', page: 1, itens: [], total: 0, acoes: [], usuarios: [] };

async function vAuditoria() {
  const app = $('#app');
  app.replaceChildren(
    el('h2', {}, 'Auditoria'),
    el('p', { class: 'sub' }, 'Quem fez o quê e quando, neste computador. A cadeia de hash permite detectar alteração do log fora do sistema.'),
    el('div', { class: 'card' },
      el('div', { class: 'bar' },
        marcado('aud-verificar', 'Verificar integridade', verificarIntegridadeAuditoria, 'btn'),
        marcado('aud-csv', 'Exportar CSV', () => baixarRota('/api/crm/auditoria/csv', 'auditoria-' + hojeISO() + '.csv', 'text/csv').catch((e) => toast(e.message)), 'btn sec')),
      el('p', { class: 'muted marg-0', id: 'aud-integridade' }, 'A verificação percorre toda a cadeia de hash do log.')),
    el('div', { class: 'bar' },
      (() => { const s = el('select', { id: 'aud-usuario', onchange: () => { S_AUD.usuario = s.value; S_AUD.page = 1; audLista(); } }, el('option', { value: '' }, 'Todos os usuários')); return s; })(),
      (() => { const s = el('select', { id: 'aud-acao', onchange: () => { S_AUD.acao = s.value; S_AUD.page = 1; audLista(); } }, el('option', { value: '' }, 'Todas as ações')); return s; })(),
      (() => { const i = el('input', { type: 'date', id: 'aud-de', value: S_AUD.de, onchange: () => { S_AUD.de = i.value; S_AUD.page = 1; audLista(); } }); return i; })(),
      (() => { const i = el('input', { type: 'date', id: 'aud-ate', value: S_AUD.ate, onchange: () => { S_AUD.ate = i.value; S_AUD.page = 1; audLista(); } }); return i; })()),
    el('div', { id: 'aud-lista' }));
  const dados = await api('/api/crm/auditoria?pageSize=1');
  S_AUD.acoes = dados.acoes || [];
  S_AUD.usuarios = dados.usuarios || [];
  const su = $('#aud-usuario');
  for (const n of S_AUD.usuarios) { const o = el('option', { value: n }, n); if (n === S_AUD.usuario) o.selected = true; su.append(o); }
  const sa = $('#aud-acao');
  for (const a of S_AUD.acoes) { const o = el('option', { value: a }, a); if (a === S_AUD.acao) o.selected = true; sa.append(o); }
  audLista();
}

async function verificarIntegridadeAuditoria() {
  const r = await api('/api/crm/auditoria/integridade');
  const alvo = $('#aud-integridade');
  if (!alvo) return;
  alvo.replaceChildren();
  alvo.append(r.ok
    ? el('span', { class: 'pill Ativo' }, `✔ Cadeia íntegra: ${r.total} registro(s) verificados`)
    : el('span', { class: 'pill Desligado' }, `✗ Cadeia quebrada a partir do registro #${r.quebradoEm} (${r.total} no total) — possível adulteração`));
}

async function audLista() {
  const alvo = $('#aud-lista');
  if (!alvo) return;
  const j = await api(`/api/crm/auditoria?usuario=${encodeURIComponent(S_AUD.usuario)}&acao=${encodeURIComponent(S_AUD.acao)}&de=${encodeURIComponent(S_AUD.de)}&ate=${encodeURIComponent(S_AUD.ate)}&page=${S_AUD.page}&pageSize=100`);
  S_AUD.total = j.total;
  alvo.replaceChildren();
  if (!j.items.length) { alvo.append(linhaVazia('Nenhum registro com esses filtros.')); return; }
  alvo.append(el('p', { class: 'muted', style: 'margin:0 0 8px' }, `${fmtN(j.total)} registro(s)`));
  const tb = el('table', {}, el('tr', {}, el('th', {}, 'Quando'), el('th', {}, 'Usuário'), el('th', {}, 'Ação'), el('th', {}, 'Sobre'), el('th', {}, 'Campos'), el('th', {}, 'Origem')));
  for (const a of j.items) {
    tb.append(el('tr', {},
      el('td', { class: 'col-nowrap' }, fmtDT(a.dataHora)),
      el('td', {}, a.usuarioNome || 'sistema'),
      el('td', {}, a.acao + (a.resultado && a.resultado !== 'ok' ? ' ⚠' : '')),
      el('td', {}, (a.entidade || '') + (a.entidadeNome ? ': ' + a.entidadeNome : '')),
      el('td', {}, (a.campos || []).join(', ')),
      el('td', {}, 'este computador')));
  }
  alvo.append(el('div', { class: 'tw' }, tb));
  const mais = pagina('aud', j.total, S_AUD.page * 100, () => { S_AUD.page += 1; audLista(); });
  if (mais) alvo.append(mais);
}

// ---------------------------------------------------------------------------
// Configurações (temas + conta)
// ---------------------------------------------------------------------------
const previa = (c) => {
  const tp = el('span', { class: 'tp' });
  tp.style.background = c.bg;
  tp.style.borderColor = c.line;
  const nav = el('span', { class: 'tpn' });
  nav.style.background = c.nav;
  const meio = el('span', { class: 'tpm' });
  const aa = el('i');
  aa.style.background = c.card;
  aa.style.borderColor = c.line;
  aa.style.color = c.ink;
  aa.textContent = 'Aa';
  const bt = el('b'); bt.style.background = c.brand;
  const s1 = el('s'); s1.style.background = c.ok;
  const s2 = el('s'); s2.style.background = c.warn;
  const s3 = el('s'); s3.style.background = c.bad;
  meio.append(aa, bt, s1, s2, s3);
  tp.append(nav, meio);
  return tp;
};

function cartaoTema(t, at, extra) {
  const botao = el('button', { type: 'button', class: 'tc' + (at === t.id ? ' on' : ''), dataset: { t: t.id } },
    previa(T().completo(t)), el('b', {}, t.nome), el('span', { class: 'muted' }, t.desc || ''),
    at === t.id ? el('span', { class: 'pill Ativo' }, 'Em uso') : null);
  return el('div', { class: 'tcw' }, botao, extra || null);
}

function contrastes(c) {
  const pares = [['Texto nos cartões', c.ink, c.card], ['Texto no fundo', c.ink, c.bg], ['Texto secundário', c.ink2, c.card], ['Botões', c.onbrand, c.brand], ['Barra lateral', c.navink, c.nav], ['Ativo', c.ok, c.okbg], ['Pendente', c.warn, c.warnbg], ['Erro', c.bad, c.badbg]];
  return pares.map(([n, a, b]) => {
    const r = T().contr(a, b);
    return el('span', { class: 'pill ' + (r >= 4.5 ? 'Ativo' : 'Pendente'), title: 'Mínimo recomendado: 4,5' }, `${n}: ${r.toFixed(1)} ${r >= 4.5 ? '✔' : '⚠'}`);
  });
}

function vConfig() {
  const TT = T();
  window.TEMA_ED = window.TEMA_ED || null;
  const at = lsGet('sindicrm.tema', 'auto');
  const claro = TT.TEMAS.find((t) => t.id === 'claro');
  const auto = { id: 'auto', nome: 'Automático', desc: 'Segue o claro/escuro do computador', v: claro.v };
  const app = $('#app');
  app.append(el('h2', {}, 'Configurações'), el('p', { class: 'sub' }, 'Aparência e conta. A escolha de tema vale para este navegador e não faz parte do backup dos dados.'));
  const grade1 = el('div', { class: 'tgrid' });
  grade1.append(cartaoTema(auto, at), ...TT.TEMAS.slice(0, 2).map((t) => cartaoTema(t, at)));
  const grade2 = el('div', { class: 'tgrid' });
  for (const t of TT.TEMAS.slice(2)) grade2.append(cartaoTema(t, at));
  app.append(el('div', { class: 'card' },
    el('h3', {}, 'Temas'),
    el('p', {}, 'Clique para aplicar na hora. Os temas famosos tiveram pequenos ajustes de cor para garantir texto legível (contraste mínimo 4,5:1).'),
    grade1,
    el('h3', { style: 'margin-top:18px' }, 'Paletas famosas'),
    grade2));

  const cu = customs();
  const acoes = (t) => {
    const row = el('div', { class: 'row', style: 'margin-top:4px' });
    for (const [a, rot] of [['ed', 'Editar'], ['dup', 'Duplicar'], ['del', 'Excluir']]) {
      row.append(marcado('tema-' + a + '-' + t.id, rot, () => acaoTema(a, t), 'btn sec sm'));
    }
    return row;
  };
  const grade3 = el('div', { class: 'tgrid' });
  for (const t of cu) grade3.append(cartaoTema(t, at, acoes(t)));
  app.append(el('div', { class: 'card' },
    el('div', { class: 'bar', style: 'margin-bottom:6px' },
      el('h3', { style: 'margin:0;flex:1' }, 'Meus temas'),
      marcado('novoTema', 'Criar tema personalizado', () => {
        const b = temaAtual() || claro;
        abrirEditor({ id: 'c_' + (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())), nome: 'Meu tema', desc: 'Personalizado', v: { ...b.v }, o: { ...(b.o || {}) } }, true);
      }, 'btn sm')),
    cu.length ? grade3 : el('p', { class: 'muted marg-0' }, 'Nenhum tema personalizado ainda. Ele começa a partir do tema em uso.'),
    el('div', { id: 'editor' })));

  const cardContaSistema = el('div', { class: 'card' },
    el('h3', {}, 'Conta e sistema'),
    el('p', {}, `SindiCRM PWA v${S.boot.versao} · dados salvos apenas neste computador, cifrados no IndexedDB (AES-256-GCM).`),
    el('div', { class: 'row' },
      marcado('cfg-sair', 'Bloquear e sair', async () => {
        try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
        S.autenticado = false;
        S.csrf = '';
        S.needsSetup = false;
        render();
      }, 'btn bad')));

  const cardConta = el('div', { class: 'card' },
    el('h3', {}, 'Minha conta'),
    el('p', {}, 'Você está acessando como ', el('b', {}, S.eu ? S.eu.nome : ''), el('span', { class: 'muted' }, ' (' + (ROTULO_PAPEL[S.eu.papel] || S.eu.papel) + ')'), '. Sua senha protege os dados neste computador; ao trocar a senha, será necessário entrar novamente.'),
    (() => {
      const atual = el('input', { type: 'password', name: 'senhaAtual', autocomplete: 'current-password', placeholder: 'Senha atual' });
      const nova = el('input', { type: 'password', name: 'nova', autocomplete: 'new-password', placeholder: 'Nova senha (mínimo 8 caracteres)' });
      const nova2 = el('input', { type: 'password', name: 'nova2', autocomplete: 'new-password', placeholder: 'Repetir a nova senha' });
      const btn = marcado('conta-trocar', 'Trocar minha senha', async () => {
        if (nova.value !== nova2.value) { toast('A repetição da nova senha não confere'); return; }
        btn.disabled = true;
        try {
          await api('/api/auth/senha', { method: 'POST', corpo: { senhaAtual: atual.value, novaSenha: nova.value } });
          toast('Senha alterada. Entre novamente com a nova senha.');
          S.autenticado = false;
          S.csrf = '';
          render();
        } catch (e) { toast(e.erros ? e.erros.join(' ') : e.message); btn.disabled = false; }
      }, 'btn');
      return el('div', { class: 'g', style: 'padding-top:8px' },
        el('label', { class: 'w2' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Senha atual')), atual),
        el('label', { class: 'w2' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Nova senha')), nova),
        el('label', { class: 'w2' }, el('span', { class: 'lbl-t' }, el('span', {}, 'Repetir nova senha')), nova2),
        el('div', { class: 'w6' }, btn));
    })());
  // Restaurar fica junto às configurações de tema; conta/sair por último
  app.append(el('div', { class: 'card' },
    el('h3', {}, 'Restaurar'),
    el('p', {}, 'Se algum tema ficar ilegível, abra o sistema com ', el('code', {}, '#tema-padrao'), ' no endereço, ou use o botão.'),
    marcado('tema-auto', 'Voltar ao padrão automático', () => escolherTema('auto'), 'btn sec')));

  const cardLocal = el('div', { class: 'card' },
    el('h3', {}, 'Armazenamento local e custódia'),
    el('p', {}, 'Os dados ficam somente neste computador, no IndexedDB do navegador usado. Limpar os dados do navegador, trocar de perfil ou mudar o endereço do site (domínio/origem) apaga o banco se não houver backup em arquivo.'),
    el('p', {}, 'Recomendações: use sempre o mesmo navegador e endereço, instale o app como PWA (ou fixe os dados no navegador) e exporte backups cifrados com frequência para uma pasta segura.'),
    el('div', { class: 'row' }, marcado('cfg-persist', 'Fixar dados neste navegador', async () => { await pedirPersistencia(); toast('Persistência solicitada ao navegador'); }, 'btn sec')));
  app.append(cardLocal);
  app.append(cardConta);
  app.append(cardContaSistema);

  app.onclick = (e) => {
    const b = e.target.closest('[data-t]');
    if (!b) return;
    escolherTema(b.dataset.t);
  };
}

function acaoTema(a, t) {
  if (a === 'ed') abrirEditor(t, false);
  else if (a === 'dup') {
    const n = { ...JSON.parse(JSON.stringify(t)), id: 'c_' + (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())), nome: t.nome + ' (cópia)', desc: 'Personalizado' };
    lsSet('sindicrm.temas', [...customs(), n]);
    go('config');
  } else if (a === 'del') excluirTema(t);
}

// Re-render das configurações sempre via go(): trocar/restaurar tema não
// pode acrescentar uma segunda cópia da tela.
function escolherTema(id) {
  lsSet('sindicrm.tema', id);
  aplicarTema(temaAtual());
  go('config');
}

async function excluirTema(t) {
  if (!await confirmarAcao({ titulo: 'Excluir tema?', mensagem: `Excluir o tema “${t.nome}”?`, txtOk: 'Excluir', perigo: true })) return;
  lsSet('sindicrm.temas', customs().filter((x) => x.id !== t.id));
  if (lsGet('sindicrm.tema', 'auto') === t.id) lsSet('sindicrm.tema', 'auto');
  aplicarTema(temaAtual());
  go('config');
}

function abrirEditor(t, novo) {
  const TT = T();
  window.TEMA_ED = { ...JSON.parse(JSON.stringify(t)), novo };
  const ed = $('#editor');
  const ctr = el('div', { id: 'ctr', class: 'row' });
  const campos = el('div');
  for (const [g, ks] of TT.TGRUPOS) {
    campos.append(el('h4', { style: 'margin:12px 0 6px' }, g));
    const linha = el('div', { class: 'ced' });
    for (const [k, l] of ks) {
      const inp = el('input', { type: 'color', dataset: { k } });
      const code = el('code', {}, '');
      const lbl = el('label', {}, l + ' ', inp, code);
      inp.addEventListener('input', () => {
        (TT.TOKB.includes(k) ? window.TEMA_ED.v : window.TEMA_ED.o)[k] = inp.value;
        edSync(k);
      });
      linha.append(lbl);
    }
    campos.append(linha);
  }
  const nome = el('input', { id: 'tnome', value: window.TEMA_ED.nome, maxlength: '40' });
  ed.replaceChildren(el('fieldset', { style: 'margin-top:14px' },
    el('legend', {}, novo ? 'Novo tema' : 'Editar tema'),
    el('label', { class: 'muted', style: 'display:block;max-width:320px' }, 'Nome do tema', nome),
    el('p', { class: 'muted' }, 'As cores mudam ao vivo na tela. Campos com ✱ são calculados a partir das outras cores; se você alterar um deles, ele fica fixo até clicar em “Recalcular”.'),
    campos,
    el('h4', { style: 'margin:14px 0 6px' }, 'Legibilidade'), ctr,
    el('div', { class: 'row', style: 'margin-top:14px' },
      el('button', { type: 'button', class: 'btn', id: 'tsalvar' }, 'Salvar tema'),
      el('button', { type: 'button', class: 'btn sec', id: 'trec' }, 'Recalcular automáticos'),
      el('button', { type: 'button', class: 'btn sec', id: 'tcanc' }, 'Cancelar'))));
  const syncInputs = (manter) => {
    const c = TT.completo(window.TEMA_ED);
    aplicarTema(window.TEMA_ED);
    ed.querySelectorAll('[data-k]').forEach((i) => {
      const k = i.dataset.k;
      if (k !== manter) i.value = c[k];
      if (i.nextElementSibling) i.nextElementSibling.textContent = c[k];
    });
    ctr.replaceChildren(...contrastes(c));
  };
  $('#trec').onclick = () => { window.TEMA_ED.o = {}; syncInputs(); };
  $('#tcanc').onclick = fecharEditor;
  $('#tsalvar').onclick = () => {
    const nm = ($('#tnome').value || '').trim();
    if (!nm) { toast('Dê um nome ao tema'); return; }
    const t2 = { ...window.TEMA_ED };
    delete t2.novo;
    t2.nome = nm;
    lsSet('sindicrm.temas', [...customs().filter((x) => x.id !== t2.id), t2]);
    lsSet('sindicrm.tema', t2.id);
    window.TEMA_ED = null;
    aplicarTema(temaAtual());
    go('config');
    toast('Tema salvo e aplicado');
  };
  syncInputs();
}
function fecharEditor() {
  window.TEMA_ED = null;
  aplicarTema(temaAtual());
  go('config');
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function carregarBoot() {
  S.boot = await api('/api/crm/bootstrap');
  S.backupLista = pode('backups') ? await api('/api/crm/backups') : [];
  S.importacoes = pode('importar') || pode('backups') ? await api('/api/crm/importacoes') : [];
  const itens = [['painel', 'Painel'], ['agenda', 'Agenda'], ['filiados', 'Servidores'], ['conferencia', 'Conferência de folha'], ['atend', 'Atendimentos']];
  if (pode('importar')) itens.push(['prefeitura', 'Base da Prefeitura']);
  if (pode('backups')) itens.push(['backup', 'Backup e dados']);
  if (pode('usuarios')) itens.push(['usuarios', 'Usuários']);
  if (pode('auditoria')) itens.push(['auditoria', 'Auditoria']);
  itens.push(['config', '⚙ Configurações']);
  document.getElementById('nav').replaceChildren(
    el('h1', {}, 'SindiCRM', el('small', {}, 'Gestão de filiados')),
    ...itens.map(([v, rot]) => el('button', { dataset: { v } }, rot)),
    el('span', { class: 'sp' }),
    el('div', { class: 'quem' }, el('b', {}, S.eu ? S.eu.nome : ''), el('span', {}, S.eu ? ' · ' + (ROTULO_PAPEL[S.eu.papel] || S.eu.papel) : '')),
    el('button', { dataset: { v: 'config' }, class: 'cfg' }, '⚙ Configurações'));
}

async function iniciar() {
  if (location.hash === '#tema-padrao') lsSet('sindicrm.tema', 'auto');
  aplicarTema(temaAtual());
  document.querySelector('nav').addEventListener('click', (e) => {
    const v = e.target.dataset && e.target.dataset.v;
    if (v && S.autenticado) go(v);
  });
  try {
    const s = await api('/api/auth/session');
    S.needsSetup = !!s.needsSetup;
    if (s.authenticated) {
      S.csrf = s.csrfToken;
      S.eu = { nome: s.nome, papel: s.papel };
      S.autenticado = true;
      await carregarBoot();
      go('painel');
    }
  } catch {}
  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }); } catch {}
  }
  if (typeof BroadcastChannel === 'function') {
    try {
      const bc = new BroadcastChannel('sindicrm');
      let t = null;
      bc.onmessage = (ev) => {
        if (!S.autenticado || !aceitaBroadcast(ev.data)) return;
        clearTimeout(t);
        t = setTimeout(async () => {
          if (document.querySelector('#dlg') && document.querySelector('#dlg').open) return;
          try {
            const ses = await api('/api/auth/session');
            if (!ses.authenticated) {
              S.autenticado = false; S.csrf = ''; S.eu = null; S.needsSetup = false;
              if (!document.querySelector('#dlg').open) render();
              return;
            }
            await carregarBoot();
            if (!document.querySelector('#dlg').open) render();
          } catch {}
        }, 250);
      };
    } catch {}
  }
  render();
}

iniciar();

})();
