// SindiCRM PWA - canonical domain.
//
// Pure business rules ported from the V13c/V16 behavior spec: no I/O, no
// storage, no HTTP. Persistence lives in store.js; UI lives in app.js.
//
// Dataset shape:
//   { filiados: [...], atendimentos: [...], importacoes: [...] }
// Each filiado carries dependentes[], historico[] and the derived folha map.

const VERSAO = 16;

// ---------------------------------------------------------------------------
// Enumerations (exact V13c values)
// ---------------------------------------------------------------------------
const STATUS = ['Nova filiação', 'Pendente', 'Ativo', 'Desligado', 'Não filiado'];
const REGIMES = ['', 'Estatutário', 'Designação Temporária', 'Terceirizada', 'Administração Indireta'];
const MOTIVOS = ['', 'Sem desconto na folha / falta', 'Não constou em folha', 'Licença sem vencimentos', 'Outro'];
const MOTIVOS_DESC = {
  'Sem desconto na folha / falta': 'Servidor ativo, mas o valor não veio descontado',
  'Não constou em folha': 'Nome não apareceu na listagem do mês',
  'Licença sem vencimentos': 'Afastamento ou licença sem remuneração',
  'Outro': 'Informar motivo específico abaixo'
};
const MODAL = ['Atendimento na hora (presencial)', 'Agendamento futuro (presencial)', 'Atendimento na hora (WhatsApp/telefone)', 'Agendamento futuro (WhatsApp/telefone)'];
const SETORES = ['Secretaria', 'Jurídico', 'Diretoria', 'Convênios', 'Financeiro', 'Conferência de folha'];
const STAT_AT = ['Agendado', 'Realizado', 'Cancelado', 'Não compareceu'];
const VINC = ['Cônjuge', 'Dependente', 'Outro'];
const FILIADO = ['Nova filiação', 'Ativo', 'Pendente'];

// Form sections: [chave, rótulo, tipo, opções, largura, obrigatório, dicaFormato]
const SECOES = [
  ['Situação da filiação', [
    ['statusFiliacao', 'Situação', 'select', STATUS, null, true, ''],
    ['competenciaUltimoDesconto', 'Última competência conferida', 'text', null, null, false, 'MM/AAAA'],
    ['motivoPendencia', 'Motivo da pendência', 'select', MOTIVOS, null, false, ''],
    ['observacaoFolha', 'Observação sobre a folha', 'text', null, 'w6', false, '']
  ]],
  ['Dados pessoais e endereço', [
    ['name', 'Nome completo', 'text', null, 'w4', true, 'Nome e sobrenome'],
    ['cpf', 'CPF', 'text', null, null, false, '000.000.000-00'],
    ['rg', 'RG', 'text', null, null, false, 'Número e órgão'],
    ['email', 'E-mail', 'email', null, null, false, 'nome@exemplo.com'],
    ['telefoneCelular', 'Telefone celular', 'text', null, null, false, '(00) 00000-0000'],
    ['naturalidade', 'Naturalidade', 'text', null, null, false, 'Cidade-UF'],
    ['nacionalidade', 'Nacionalidade', 'text', null, null, false, ''],
    ['enderecoLogradouro', 'Endereço residencial', 'text', null, 'w4', false, ''],
    ['enderecoNumero', 'Nº', 'text', null, null, false, 'Nº ou S/N'],
    ['enderecoBairro', 'Bairro', 'text', null, null, false, ''],
    ['enderecoCep', 'CEP', 'text', null, null, false, '00000-000'],
    ['enderecoCidadeUf', 'Cidade-UF', 'text', null, null, false, 'Cidade-UF']
  ]],
  ['Dados funcionais', [
    ['matricula', 'Matrícula', 'text', null, null, false, 'Somente letras/números'],
    ['regime', 'Regime', 'select', REGIMES, null, false, ''],
    ['dataAdmissao', 'Data de admissão', 'date', null, null, false, 'DD/MM/AAAA'],
    ['cargo', 'Cargo', 'text', null, null, false, ''],
    ['funcao', 'Função', 'text', null, null, false, ''],
    ['setorTrabalho', 'Setor de trabalho', 'text', null, null, false, ''],
    ['secretariaLotacao', 'Secretaria de lotação', 'text', null, 'w6', false, '']
  ]],
  ['Autorização de desconto em folha', [
    ['autorizacaoDescontoAssinada', 'Ficha assinada: 2% do vencimento básico, imposto sindical anual, convênios via ofício da presidência e ciência do estatuto', 'checkbox', null, null, false, ''],
    ['dataAutorizacao', 'Data da assinatura', 'date', null, null, false, 'Obrigatória se assinada']
  ]]
];
const CAMPOS = SECOES.flatMap((s) => s[1]).map((c) => c[0]);
const CATALOGO = ['naturalidade', 'nacionalidade', 'enderecoBairro', 'enderecoCidadeUf', 'cargo', 'funcao', 'setorTrabalho', 'secretariaLotacao'];

// ---------------------------------------------------------------------------
// Utilities (verbatim V13c)
// ---------------------------------------------------------------------------
const uid = () => {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(8);
  if (c && c.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 8; i++) b[i] = Math.floor(Math.random() * 256);
  return Date.now().toString(36) + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
};
const agoraLocal = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
const hojeISO = () => agoraLocal().slice(0, 10);
const fmtD = (d) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const fmtDT = (d) => (d ? fmtD(d) + ' ' + d.slice(11, 16) : '');
const competenciaPadrao = (h = new Date()) => {
  const d = new Date(h.getFullYear(), h.getMonth() - 1, 1);
  return String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
};
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const deepClone = (o) => JSON.parse(JSON.stringify(o));

// Memoized search key (cleared by limparMemo after mutations).
const K = new Map(), K2 = new Map();
let IDX = null;
const limparMemo = () => { K.clear(); K2.clear(); IDX = null; };
const memo = (o, g) => {
  let k = K.get(o);
  if (k === undefined) { k = norm(g(o)); K.set(o, k); }
  return k;
};
const chave = (f) => memo(f, (f) => [f.name, f.matricula, f.cpf, String(f.cpf || '').replace(/\D/g, ''), f.cargo, f.secretariaLotacao].join(' '));
const nk = (f) => {
  let k = K2.get(f);
  if (k === undefined) { k = norm(f.name); K2.set(f, k); }
  return k;
};
const cmpNome = (a, b) => {
  const x = nk(a), y = nk(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

// Current dataset (set explicitly by the caller: repository or tests).
let DS = null;
const definirDataset = (d) => { DS = d; limparMemo(); };
const getF = (id) => {
  if (!IDX && DS) IDX = new Map(DS.filiados.map((f) => [f.id, f]));
  return IDX ? IDX.get(id) : undefined;
};

const deb = (fn, ms = 120) => { let t; return (e) => { clearTimeout(t); t = setTimeout(() => fn(e), ms); }; };

const STATUS_LIST = STATUS;
const dg = (v) => String(v || '').replace(/\D/g, '');
const PREP = new Set(['da', 'de', 'do', 'das', 'dos', 'e', 'di', 'du']);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UFS = 'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');

function titulo(v) {
  v = String(v || '').trim().replace(/\s+/g, ' ');
  if (!v) return '';
  const caps = v === v.toUpperCase();
  return v.split(' ').map((w, i) => {
    const l = w.toLowerCase();
    if (i && PREP.has(l)) return l;
    if (i && /^(i{1,3}|iv|vi{0,3}|ix|x)$/.test(l)) return w.toUpperCase();
    if (!caps && w.length > 1 && w.length <= 4 && w === w.toUpperCase() && /\p{L}/u.test(w)) return w;
    return l.replace(/(^|[-'/(/])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  }).join(' ');
}
const maskFone = (v) => {
  const d = dg(v).slice(0, 11);
  return d.length > 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length > 6 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : d.length > 2 ? `(${d.slice(0, 2)}) ${d.slice(2)}` : d;
};
const maskCep = (v) => { const d = dg(v).slice(0, 8); return d.length > 5 ? d.slice(0, 5) + '-' + d.slice(5) : d; };
const maskCpf = (v) => dg(v).slice(0, 11).replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
function cpfOk(v) {
  const d = dg(v);
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  for (const t of [9, 10]) {
    let s = 0;
    for (let i = 0; i < t; i++) s += d[i] * (t + 1 - i);
    if ((s * 10 % 11) % 10 != d[t]) return false;
  }
  return true;
}
const normComp = (v) => {
  v = String(v || '').trim().replace(/^(\d{2})(\d{4})$/, '$1/$2');
  const m = v.match(/^(\d{1,2})\s*[\/.-]\s*(\d{4})$/);
  if (!m) return '';
  const mm = +m[1];
  return mm >= 1 && mm <= 12 && +m[2] >= 2000 ? String(mm).padStart(2, '0') + '/' + m[2] : '';
};
const logr = (v) => v.replace(/^R\.?\s+/i, 'Rua ').replace(/^Av\.?\s+/i, 'Avenida ').replace(/^(Trav|Tv)\.?\s+/i, 'Travessa ').replace(/^Al\.?\s+/i, 'Alameda ').replace(/^Est\.?\s+/i, 'Estrada ');
function cidUf(v) {
  const m = v.match(/^(.*?)\s*[-\/,]\s*([A-Za-z]{2})$/);
  if (!m) return { v: titulo(v), err: 'Use o formato Cidade-UF, ex.: Campinas-SP' };
  const uf = m[2].toUpperCase();
  return UFS.includes(uf) ? { v: titulo(m[1]) + '-' + uf } : { v, err: 'UF inválida: ' + m[2] };
}
function lev(a, b) {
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
}
const normMat = (v) => String(v ?? '').toUpperCase().replace(/\s+/g, '');
const chMat = (v) => normMat(v).replace(/[^A-Z0-9]/g, '').replace(/^0+(?=.)/, '');
const cmpComp = (a, b) => {
  const k = (c) => c.slice(3) + c.slice(0, 2);
  return k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0;
};
const dataISO = (v) => {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v) ? '' : new Date(v.getTime() + 432e5).toISOString().slice(0, 10);
  const s = String(v).trim();
  let m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return m[3] + '-' + m[2] + '-' + m[1];
  m = s.match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : '';
};
const mapRegime = (q) => {
  q = norm(q);
  if (!q) return '';
  if (q.includes('estatut')) return 'Estatutário';
  if (/tempor|\bact\b|designa/.test(q)) return 'Designação Temporária';
  if (q.includes('terceir')) return 'Terceirizada';
  if (/indireta|autarq|fundac/.test(q)) return 'Administração Indireta';
  return '';
};
function colv(r, cands) {
  if (!r || typeof r !== 'object') return '';
  const ks = Object.keys(r);
  for (const c of cands) {
    const k = ks.find((key) => norm(key) === norm(c));
    if (k != null && r[k] !== null && r[k] !== undefined && String(r[k]).trim() !== '') return r[k];
  }
  return '';
}
function extrairArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  for (const k of ['dados', 'data', 'items', 'itens', 'resultado', 'resultados', 'registros', 'servidores', 'value']) {
    if (Array.isArray(payload[k])) return payload[k];
  }
  return [];
}

// Timeline entry with the V13c dedupe rule (same title + detail + day = skip).
function reg(f, tipo, t, d) {
  const h = (f.historico = f.historico || []);
  const u = h[h.length - 1];
  if (u && u.titulo === t && u.detalhe === (d || '') && u.data.slice(0, 10) === agoraLocal().slice(0, 10)) return;
  h.push({ data: agoraLocal(), tipo, titulo: t, detalhe: d || '' });
}

// ---------------------------------------------------------------------------
// Field normalization / validation (verbatim rules from V13c norm1)
// ---------------------------------------------------------------------------
const MAX_CAMPO = 300;
function norm1(k, v) {
  v = String(v ?? '').trim();
  if (v.length > MAX_CAMPO) v = v.slice(0, MAX_CAMPO);
  if (k === 'name') {
    v = titulo(v);
    return v.split(' ').length < 2 ? { v, err: 'Informe o nome completo (nome e sobrenome)' } : { v };
  }
  if (!v) return { v: '' };
  if (['statusFiliacao', 'motivoPendencia', 'regime', 'observacaoFolha'].includes(k)) return { v };
  switch (k) {
    case 'depname': return { v: titulo(v) };
    case 'cpf': { const c = maskCpf(v); return cpfOk(c) ? { v: c } : { v: c, err: 'CPF inválido: verifique os 11 dígitos' }; }
    case 'rg': return { v: v.toUpperCase() };
    case 'email': v = v.toLowerCase(); return EMAIL.test(v) ? { v } : { v, err: 'E-mail inválido (use nome@dominio.com)' };
    case 'telefoneCelular': { const d = dg(v); return (d.length === 10 || (d.length === 11 && d[2] === '9')) ? { v: maskFone(v) } : { v, err: 'Telefone inválido: informe DDD + número' }; }
    case 'enderecoCep': return dg(v).length === 8 ? { v: maskCep(v) } : { v, err: 'CEP inválido: use 8 dígitos (00000-000)' };
    case 'competenciaUltimoDesconto': { const c = normComp(v); return c ? { v: c } : { v, err: 'Competência inválida: use MM/AAAA, por exemplo 10/2026' }; }
    case 'matricula': return { v: v.toUpperCase().replace(/\s+/g, '') };
    case 'enderecoNumero': return { v: v.toUpperCase().replace(/^S\/?N$/, 'S/N') };
    case 'enderecoLogradouro': return { v: logr(titulo(v)) };
    case 'naturalidade': case 'enderecoCidadeUf': return cidUf(v);
    case 'dataAdmissao': case 'dataAutorizacao':
      return v > hojeISO() ? { v, err: 'A data não pode ser futura' } : v < '1950-01-01' ? { v, err: 'Data inválida' } : { v };
  }
  return { v: titulo(v) };
}

// Canonical catalog value: adopt the existing spelling on exact match.
function canonValor(k, v) {
  const ls = usados(k);
  const nv = norm(v);
  const ex = ls.find((x) => norm(x) === nv);
  return ex || v;
}
function usados(k) {
  const m = {};
  (DS ? DS.filiados : []).forEach((f) => { if (f[k]) m[f[k]] = (m[f[k]] || 0) + 1; });
  return Object.keys(m).sort((a, b) => m[b] - m[a]);
}

const novoFiliado = () => {
  const f = { id: uid(), dependentes: [], historico: [] };
  CAMPOS.forEach((k) => { f[k] = ''; });
  f.autorizacaoDescontoAssinada = false;
  return f;
};

// Server-side validation of a filiado payload (replaces the V13c form-based
// validar). ctx: { outroMatricula, outroCpf, canon(k,v) } - lookups supplied
// by the repository. Returns { n, er } with human-readable error strings.
function validarPayload(p, id, ctx = {}) {
  const n = { ...novoFiliado(), ...p };
  delete n.folha;
  delete n.dataUltimaConferenciaFolha;
  delete n.saiuDaBase;
  delete n.naBasePrefeitura;
  delete n.dataImportacaoPrefeitura;
  delete n.competenciaBasePrefeitura;
  delete n.origem;
  delete n.apiServidorId;
  const er = [];
  for (const k of CAMPOS) {
    if (k === 'autorizacaoDescontoAssinada') {
      n[k] = p[k] === true || p[k] === 'true' || p[k] === 1 || p[k] === '1' || p[k] === 'sim' || p[k] === 'x';
      continue;
    }
    const r = norm1(k, p[k]);
    if (r.err) er.push(r.err);
    else n[k] = r.v;
    if (!r.err && r.v && CATALOGO.includes(k) && ctx.canon) n[k] = ctx.canon(k, r.v);
  }
  if (n.matricula && ctx.outroMatricula) er.push(`A matrícula ${n.matricula} já pertence a ${ctx.outroMatricula.name}`);
  if (n.cpf && ctx.outroCpf && norm(ctx.outroCpf.name) !== norm(n.name)) er.push(`O CPF ${n.cpf} já pertence a ${ctx.outroCpf.name}`);
  if (n.autorizacaoDescontoAssinada && !n.dataAutorizacao) er.push('Informe a data da assinatura da autorização');
  if (n.statusFiliacao !== 'Pendente') n.motivoPendencia = '';
  // V13c default for a brand-new ficha without an explicit status
  if (!n.statusFiliacao) n.statusFiliacao = 'Nova filiação';
  if (!STATUS.includes(n.statusFiliacao)) er.push('Situação inválida');
  if (n.motivoPendencia && !MOTIVOS.includes(n.motivoPendencia)) er.push('Motivo de pendência inválido');
  if (n.regime && !REGIMES.includes(n.regime)) er.push('Regime inválido');
  // Dependentes
  const deps = Array.isArray(p.dependentes) ? p.dependentes : [];
  if (deps.length > 30) er.push('No máximo 30 dependentes por filiado');
  const cpfs = new Set();
  if (n.cpf) cpfs.add(n.cpf);
  let conj = 0;
  n.dependentes = deps.map((dp) => {
    const o = { name: '', tipoVinculo: 'Dependente', cpf: '', rg: '' };
    const rn = norm1('depname', dp.name);
    if (rn.err || !rn.v) er.push('Preencha o nome do dependente ou remova a linha');
    else o.name = rn.v;
    o.tipoVinculo = VINC.includes(dp.tipoVinculo) || /^Dependente/.test(String(dp.tipoVinculo || '')) ? (/^Dependente/.test(String(dp.tipoVinculo || '')) ? 'Dependente' : dp.tipoVinculo) : 'Dependente';
    if (o.tipoVinculo === 'Cônjuge' && ++conj > 1) er.push('Só pode haver um cônjuge por filiado');
    if (o.cpf !== undefined && dp.cpf) {
      const c = maskCpf(dp.cpf);
      if (!cpfOk(c)) er.push(`CPF inválido para ${o.name || 'dependente'}`);
      else { o.cpf = c; if (cpfs.has(o.cpf)) er.push(`CPF ${o.cpf} repetido (já usado pelo titular ou outro dependente)`); cpfs.add(o.cpf); }
    }
    o.rg = String(dp.rg || '').toUpperCase();
    return o;
  });
  return { n, er: [...new Set(er)] };
}

// ---------------------------------------------------------------------------
// Payroll reading + consolidation (verbatim V13c; same mapping for XLSX, CSV
// of the Prefeitura report and the transparency API rows)
// ---------------------------------------------------------------------------
function lerLinhas(rows) {
  const st = { lidas: rows.length, semNome: 0, cpfMasc: 0, quadros: new Set() };
  const regs = [];
  for (const r of rows) {
    const nome = String(colv(r, ['ServidorNome', 'Nome', 'Servidor'])).trim();
    if (!nome) { st.semNome++; continue; }
    const cpfRaw = String(colv(r, ['ServidorCpf', 'CPF'])).trim();
    if (cpfRaw.includes('*')) st.cpfMasc++;
    const quadro = String(colv(r, ['QuadroNome', 'Quadro', 'Regime'])).trim();
    const regime = mapRegime(quadro);
    if (quadro && !regime) st.quadros.add(quadro);
    const adm = dataISO(colv(r, ['DataAdmissao', 'Admissao']));
    regs.push({
      name: titulo(nome),
      matricula: normMat(colv(r, ['Matricula', 'Matrícula'])),
      cpf: !cpfRaw.includes('*') && cpfOk(cpfRaw) ? maskCpf(cpfRaw) : '',
      regime, quadro,
      cargo: titulo(String(colv(r, ['CargoNome', 'Cargo']))),
      lotacao: titulo(String(colv(r, ['LotacaoNome', 'Lotacao', 'Secretaria']))),
      dataAdmissao: adm && adm >= '1950-01-01' && adm <= hojeISO() ? adm : '',
      comp: normComp(String(colv(r, ['Mes', 'Mês'])).padStart(2, '0') + '/' + colv(r, ['Ano']))
    });
  }
  return { regs, st };
}

// Variant for the transparency API: keeps the stable server id, function and
// raw quadro so the sync pipeline can match férias/licenças to a filiado.
function lerLinhasApi(rows, exercicio, mes) {
  const st = { lidas: rows.length, semNome: 0, cpfMasc: 0, quadros: new Set() };
  const regs = [];
  const compPadrao = exercicio && mes ? normComp(String(mes).padStart(2, '0') + '/' + exercicio) : '';
  for (const r of rows) {
    const nome = titulo(String(colv(r, ['ServidorNome', 'Nome', 'Servidor', 'NomeServidor', 'nome'])));
    if (!nome) { st.semNome++; continue; }
    const cpfRaw = String(colv(r, ['ServidorCpf', 'CPF', 'Cpf', 'cpf']) || '').trim();
    if (cpfRaw.includes('*')) st.cpfMasc++;
    const quadro = String(colv(r, ['QuadroNome', 'Quadro', 'Regime', 'TipoVinculo', 'quadro']) || '').trim();
    const regime = mapRegime(quadro);
    if (quadro && !regime) st.quadros.add(quadro);
    const adm = dataISO(colv(r, ['DataAdmissao', 'Admissao', 'DataPosse', 'dataAdmissao']));
    const mStr = colv(r, ['Mes', 'Mês', 'Periodo', 'mes', 'periodo']) || mes || '';
    const aStr = colv(r, ['Ano', 'Exercicio', 'Exercício', 'ano', 'exercicio']) || exercicio || '';
    const comp = mStr && aStr ? normComp(String(mStr).padStart(2, '0') + '/' + aStr) : compPadrao;
    const externoId = String(colv(r, ['cd_Servidor', 'ServidorId', 'IdServidor', 'Id', 'id']) || '').trim();
    regs.push({
      externoId,
      name: nome,
      matricula: normMat(colv(r, ['Matricula', 'Matrícula', 'CodigoMatricula', 'matricula'])),
      cpf: !cpfRaw.includes('*') && cpfOk(cpfRaw) ? maskCpf(cpfRaw) : '',
      regime, quadro,
      cargo: titulo(String(colv(r, ['CargoNome', 'Cargo', 'DescricaoCargo', 'cargo']) || '')),
      funcao: titulo(String(colv(r, ['FuncaoNome', 'Funcao', 'Função', 'funcao']) || '')),
      lotacao: titulo(String(colv(r, ['LotacaoNome', 'LotacaoServidorNome', 'Lotacao', 'Secretaria', 'Unidade', 'Orgao', 'lotacao']) || '')),
      dataAdmissao: adm && adm >= '1950-01-01' && adm <= hojeISO() ? adm : '',
      comp
    });
  }
  return { regs, st };
}

function consolidar(regs) {
  const m = new Map();
  for (const x of regs) {
    const k = x.matricula ? 'M' + chMat(x.matricula) : x.externoId ? 'E' + x.externoId : 'N' + norm(x.name);
    const e = m.get(k);
    if (!e) m.set(k, { ...x, rubricas: 1 });
    else {
      e.rubricas++;
      for (const c of ['cpf', 'regime', 'quadro', 'cargo', 'funcao', 'lotacao', 'dataAdmissao', 'comp', 'matricula', 'externoId']) {
        if (!e[c] && x[c]) e[c] = x[c];
      }
    }
  }
  return [...m.values()];
}

// ---------------------------------------------------------------------------
// The merge pipeline (V13c mesclarBase + the V14g API change-tracking rules,
// unified through options). One pipeline, no duplication:
//   detectarSaida            -> flag servers absent from the base (V13c rule)
//   rastrearMudancasFuncionais -> API sync overwrites functional fields
//                                (cargo, lotação) and records timeline events
//   origem                   -> 'Prefeitura' (file) | 'Prefeitura-API'
// The function tracks every touched record id (R.tocados / R.criados) so the
// repository can persist exactly the affected rows.
// ---------------------------------------------------------------------------
function mesclarBase(d, regs, o = {}) {
  const agora = agoraLocal();
  const hoje = agora.slice(0, 10);
  const api = o.origem === 'Prefeitura-API';
  const R = { novos: 0, enriquecidos: 0, campos: 0, iguais: 0, saiu: 0, voltou: 0, conflitos: [], mudancasCargo: 0, mudancasLotacao: 0, tocados: new Set(), criados: [] };
  const pm = new Map(), pe = new Map(), cpfs = new Map(), vistos = new Set();
  const livre = (c, nm) => !cpfs.has(c) || cpfs.get(c) === norm(nm);
  d.filiados.forEach((f) => {
    if (f.matricula) pm.set(chMat(f.matricula), f);
    if (f.apiServidorId) pe.set(String(f.apiServidorId), f);
    if (f.cpf && !cpfs.has(f.cpf)) cpfs.set(f.cpf, norm(f.name));
  });
  for (const x of regs) {
    if (x.matricula) vistos.add(chMat(x.matricula));
    let f = x.matricula ? pm.get(chMat(x.matricula)) : null;
    if (!f && x.externoId) f = pe.get(String(x.externoId));
    if (!f && !x.matricula) {
      const c = d.filiados.filter((y) => !y.matricula && norm(y.name) === norm(x.name));
      if (c.length === 1) f = c[0];
    }
    if (!f) {
      const nf = novoFiliado();
      const cpf = x.cpf && livre(x.cpf, x.name) ? x.cpf : '';
      Object.assign(nf, {
        name: x.name,
        matricula: x.matricula,
        cpf,
        regime: x.regime,
        funcao: x.funcao || '',
        cargo: x.cargo,
        setorTrabalho: x.lotacao,
        secretariaLotacao: x.lotacao,
        dataAdmissao: x.dataAdmissao,
        statusFiliacao: 'Não filiado',
        observacaoFolha: [(api ? 'API Prefeitura' : 'Base Prefeitura') + (x.comp ? ' ' + x.comp : ''), x.quadro && !x.regime ? 'Quadro: ' + x.quadro : ''].filter(Boolean).join(' · '),
        origem: api ? 'Prefeitura-API' : 'Prefeitura',
        apiServidorId: x.externoId || '',
        naBasePrefeitura: true,
        dataImportacaoPrefeitura: agora,
        competenciaBasePrefeitura: x.comp
      });
      if (cpf && !cpfs.has(cpf)) cpfs.set(cpf, norm(x.name));
      reg(nf, 'cadastro', api ? 'Importado via API da Prefeitura' : 'Importado da base da Prefeitura', 'Situação inicial: Não filiado' + (x.comp ? ' · Ref. ' + x.comp : ''));
      d.filiados.push(nf);
      if (nf.matricula) pm.set(chMat(nf.matricula), nf);
      if (nf.apiServidorId) pe.set(String(nf.apiServidorId), nf);
      R.novos++;
      R.criados.push(nf.id);
      R.tocados.add(nf.id);
      continue;
    }
    let n = 0;
    const pr = (k, v) => {
      if (v && !f[k]) { f[k] = v; n++; }
    };
    if (o.rastrearMudancasFuncionais && x.cargo) {
      if (!f.cargo) { f.cargo = x.cargo; n++; }
      else if (norm(f.cargo) !== norm(x.cargo)) {
        const anterior = f.cargo;
        f.cargo = x.cargo;
        R.mudancasCargo++;
        reg(f, 'cargo', `Cargo alterado: ${anterior} → ${x.cargo}`, ['API Prefeitura', x.comp || '', 'em ' + fmtD(hoje)].filter(Boolean).join(' · '));
        R.tocados.add(f.id);
      }
    }
    if (o.rastrearMudancasFuncionais && x.lotacao) {
      const atualLot = f.secretariaLotacao || f.setorTrabalho || '';
      if (!atualLot) { f.secretariaLotacao = x.lotacao; f.setorTrabalho = x.lotacao; n++; }
      else if (norm(atualLot) !== norm(x.lotacao)) {
        f.secretariaLotacao = x.lotacao;
        if (!f.setorTrabalho || norm(f.setorTrabalho) === norm(atualLot)) f.setorTrabalho = x.lotacao;
        R.mudancasLotacao++;
        reg(f, 'lotacao', `Lotação alterada: ${atualLot} → ${x.lotacao}`, ['API Prefeitura', x.comp || '', 'em ' + fmtD(hoje)].filter(Boolean).join(' · '));
        R.tocados.add(f.id);
      }
    }
    pr('regime', x.regime);
    pr('funcao', x.funcao);
    pr('dataAdmissao', x.dataAdmissao);
    pr('cargo', x.cargo);
    pr('secretariaLotacao', x.lotacao);
    pr('setorTrabalho', x.lotacao);
    if (x.externoId && !f.apiServidorId) { f.apiServidorId = x.externoId; R.tocados.add(f.id); }
    if (x.cpf) {
      if (!f.cpf) {
        if (livre(x.cpf, f.name)) { f.cpf = x.cpf; cpfs.set(x.cpf, norm(f.name)); n++; }
        else R.conflitos.push(`${f.name}: CPF ${x.cpf} já pertence a outro cadastro (não aplicado)`);
      } else if (f.cpf !== x.cpf) {
        R.conflitos.push(`${f.name}: CPF difere (cadastro ${f.cpf} × base ${x.cpf}) — mantido o do cadastro`);
      }
    }
    if (f.saiuDaBase) {
      f.saiuDaBase = '';
      reg(f, 'situacao', 'Voltou a constar na base da Prefeitura', (api ? 'Sincronização API' : 'Importação') + ' de ' + fmtD(hoje));
      R.voltou++;
    }
    f.naBasePrefeitura = true;
    f.dataImportacaoPrefeitura = agora;
    if (x.comp) f.competenciaBasePrefeitura = x.comp;
    if (n) {
      R.enriquecidos++;
      R.campos += n;
      reg(f, 'cadastro', api ? 'Cadastro enriquecido via API da Prefeitura' : 'Cadastro enriquecido pela base da Prefeitura', n + ' campo(s) preenchido(s)');
    } else R.iguais++;
    R.tocados.add(f.id);
  }
  if (o.detectarSaida) {
    d.filiados.forEach((f) => {
      if (f.matricula && !f.saiuDaBase && f.statusFiliacao !== 'Desligado' && (f.naBasePrefeitura || f.statusFiliacao !== 'Não filiado') && !vistos.has(chMat(f.matricula))) {
        f.saiuDaBase = hoje;
        reg(f, 'situacao', 'Não consta na base da Prefeitura', (api ? 'Sincronização API' : 'Importação') + ' de ' + fmtD(hoje));
        R.saiu++;
        R.tocados.add(f.id);
      }
    });
  }
  (d.importacoes = d.importacoes || []).push({
    data: agora, arquivo: o.arquivo || '', competencia: (regs.find((x) => x.comp) || {}).comp || '',
    linhas: regs.length, novos: R.novos, enriquecidos: R.enriquecidos, iguais: R.iguais,
    saiu: R.saiu, voltou: R.voltou, mudancasCargo: R.mudancasCargo, mudancasLotacao: R.mudancasLotacao, origem: api ? 'api' : 'arquivo'
  });
  return R;
}

// ---------------------------------------------------------------------------
// CSV (verbatim V13c mesclarCSV + parseCSV + dependentes wire format)
// ---------------------------------------------------------------------------
const parseDeps = (v) => String(v || '').split('|').map((x) => x.trim()).filter(Boolean).map((x) => {
  const [p, t, c, r] = x.split(':').map((y) => y.trim());
  return {
    name: titulo(p),
    tipoVinculo: VINC.includes(t) ? t : (/^c[oô]njuge/i.test(t || '') ? 'Cônjuge' : 'Dependente'),
    cpf: c ? maskCpf(c) : '',
    rg: (r || '').toUpperCase()
  };
}).filter((d) => d.name);

function mesclarCSV(d, rows, h) {
  const R = { novos: 0, atualizados: 0, iguais: 0, erros: [], tocados: new Set(), criados: [] };
  const pm = new Map(), pc = new Map();
  const idx = () => {
    pm.clear(); pc.clear();
    d.filiados.forEach((f) => {
      if (f.matricula) pm.set(chMat(f.matricula), f);
      if (f.cpf && !pc.has(f.cpf)) pc.set(f.cpf, f);
    });
  };
  idx();
  rows.forEach((l, li) => {
    const L = 'Linha ' + (li + 2) + ': ';
    const o = {};
    let dep = null;
    h.forEach((k, i) => {
      k = k.trim();
      const raw = String(l[i] ?? '').trim();
      if (k === 'dependentes') { dep = parseDeps(raw); return; }
      if (!CAMPOS.includes(k) || !raw) return;
      if (k === 'autorizacaoDescontoAssinada') { o[k] = /^(1|sim|true|x)$/i.test(raw); return; }
      if (k === 'statusFiliacao' && !STATUS.includes(raw)) { R.erros.push(L + 'situação inválida “' + raw + '” ignorada'); return; }
      const r = norm1(k, raw);
      if (r.err && k !== 'name') R.erros.push(L + r.err + ' (campo ' + k + ' ignorado)');
      else if (r.v) o[k] = r.v;
    });
    if (!o.name && !(o.matricula && pm.has(chMat(o.matricula)))) { R.erros.push(L + 'sem nome — linha ignorada'); return; }
    let f = o.matricula ? pm.get(chMat(o.matricula)) : null;
    const dc = o.cpf && pc.get(o.cpf);
    if (!f && dc && !o.matricula) f = dc;
    if (o.cpf && dc && dc !== f && norm(dc.name) !== norm(o.name || (f || {}).name)) {
      R.erros.push(L + 'CPF ' + o.cpf + ' pertence a ' + dc.name + ' (CPF ignorado)');
      delete o.cpf;
    }
    if (!f) {
      const nf = novoFiliado();
      nf.statusFiliacao = 'Nova filiação';
      Object.assign(nf, o);
      if (dep) nf.dependentes = dep;
      reg(nf, 'cadastro', 'Importado por planilha CSV', 'Situação inicial: ' + nf.statusFiliacao);
      d.filiados.push(nf);
      idx();
      R.novos++;
      R.criados.push(nf.id);
      R.tocados.add(nf.id);
      return;
    }
    let n = 0;
    for (const k in o) {
      if (o[k] !== '' && f[k] !== o[k]) { f[k] = o[k]; n++; }
    }
    f.dependentes = f.dependentes || [];
    if (dep) {
      for (const x of dep) {
        if (!f.dependentes.some((y) => (x.cpf && y.cpf === x.cpf) || norm(y.name) === norm(x.name))) { f.dependentes.push(x); n++; }
      }
    }
    if (n) {
      reg(f, 'cadastro', 'Atualizado por planilha CSV', n + ' campo(s) alterado(s)');
      R.atualizados++;
      idx();
    } else R.iguais++;
    R.tocados.add(f.id);
  });
  return R;
}

function parseCSV(t) {
  t = t.replace(/^\ufeff/, '');
  const sep = ((t.split('\n')[0].match(/;/g) || []).length >= (t.split('\n')[0].match(/,/g) || []).length) ? ';' : ',';
  const rows = [];
  let r = [], c = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"' && t[i + 1] === '"') { c += '"'; i++; }
      else if (ch === '"') q = false;
      else c += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { r.push(c); c = ''; }
    else if (ch === '\n') { r.push(c.replace(/\r$/, '')); rows.push(r); r = []; c = ''; }
    else c += ch;
  }
  if (c || r.length) { r.push(c.replace(/\r$/, '')); rows.push(r); }
  return rows.filter((x) => x.some((v) => v.trim()));
}

// ---------------------------------------------------------------------------
// Payroll conference (the exact V13c state machine, made transactional)
// ---------------------------------------------------------------------------
// conferirFolha(id, comp, ok, motivo) mutates the filiado in the current
// dataset and returns the undo snapshot for the repository to persist.
function conferirFolha(id, comp, ok, motivo = '') {
  comp = normComp(comp);
  const f = getF(id);
  if (!f) return { ok: false, erro: 'Filiado não encontrado' };
  if (!comp) return { ok: false, erro: 'Competência inválida: use MM/AAAA' };
  const antes = f.statusFiliacao;
  const t = (ok ? 'Desconto confirmado — ' : 'Desconto não efetuado — ') + comp;
  const snap = {
    st: antes, comp: f.competenciaUltimoDesconto, mot: f.motivoPendencia,
    dc: f.dataUltimaConferenciaFolha, c2: comp, fo: (f.folha || {})[comp],
    hl: (f.historico || []).length, ok, motNovo: ''
  };
  if (ok) {
    f.statusFiliacao = 'Ativo';
    if (!f.competenciaUltimoDesconto || cmpComp(comp, f.competenciaUltimoDesconto) >= 0) f.competenciaUltimoDesconto = comp;
    f.motivoPendencia = '';
    reg(f, 'folha', t, antes !== 'Ativo' ? `Situação: ${antes} → Ativo` : '');
  } else if (antes === 'Nova filiação') {
    reg(f, 'folha', t, 'Segue como Nova filiação, aguardando o 1º desconto');
  } else {
    const mot = String(motivo || '').trim();
    if (!mot) return { ok: false, erro: 'Informe o motivo da pendência' };
    const baseMot = mot.startsWith('Outro:') ? 'Outro' : mot;
    if (!MOTIVOS.includes(baseMot)) return { ok: false, erro: 'Motivo de pendência inválido' };
    f.statusFiliacao = 'Pendente';
    f.motivoPendencia = baseMot;
    snap.motNovo = mot;
    reg(f, 'folha', t, `Motivo: ${mot}. Situação: ${antes} → Pendente`);
  }
  (f.folha = f.folha || {})[comp] = { r: ok ? 'ok' : 'nao', mot: snap.motNovo, data: hojeISO() };
  f.dataUltimaConferenciaFolha = hojeISO();
  return { ok: true, snap };
}

// desfazerFolha(id, comp, snap): snap null removes only the mark (V13c
// previous-session path); a snapshot restores status, competence, motive,
// conference date, the folha entry and truncates the timeline.
function desfazerFolha(id, comp, snap) {
  comp = normComp(comp);
  const f = getF(id);
  if (!f) return { ok: false, erro: 'Filiado não encontrado' };
  if (!comp) return { ok: false, erro: 'Competência inválida' };
  if (!snap) {
    if (f.folha && f.folha[comp]) {
      delete f.folha[comp];
      reg(f, 'folha', 'Marcação de conferência removida — ' + comp, 'Situação não alterada');
      return { ok: true, modo: 'marcacao' };
    }
    return { ok: false, erro: 'Não há marcação para desfazer' };
  }
  f.statusFiliacao = snap.st;
  f.competenciaUltimoDesconto = snap.comp;
  f.motivoPendencia = snap.mot;
  f.dataUltimaConferenciaFolha = snap.dc;
  f.historico = (f.historico || []).slice(0, snap.hl);
  if (snap.fo) (f.folha = f.folha || {})[snap.c2] = snap.fo;
  else if (f.folha) delete f.folha[snap.c2];
  return { ok: true, modo: 'completo' };
}

// ---------------------------------------------------------------------------
// Occurrences from the transparency API (férias, licenças, cessões)
// ---------------------------------------------------------------------------
function normalizarOcorrencia(item, categoriaPadrao) {
  const nome = titulo(colv(item, ['ServidorNome', 'Nome', 'Servidor', 'nome']));
  const matricula = normMat(colv(item, ['Matricula', 'Matrícula', 'trServidorDesc', 'matricula']));
  const cpfRaw = String(colv(item, ['ServidorCpf', 'CPF', 'Cpf', 'cpf']) || '').trim();
  const cpf = !cpfRaw.includes('*') && cpfOk(cpfRaw) ? maskCpf(cpfRaw) : '';
  const servidorId = String(colv(item, ['idtrServidor', 'cd_Servidor', 'ServidorId', 'IdServidor', 'Id', 'id']) || '').trim();
  const tipo = String(colv(item, ['Tipo', 'TipoLicenca', 'Motivo', 'Descricao', 'Assunto', 'situacaoDesc', 'tipo']) || categoriaPadrao).trim();
  const inicio = dataISO(colv(item, ['DataInicio', 'dataInicio', 'Inicio', 'DataAfastamento', 'DataInicial'])) || '';
  const fim = dataISO(colv(item, ['DataFim', 'dataFim', 'DataTermino', 'dataTermino', 'DataFinal'])) || '';
  const detalhe = String(colv(item, ['Observacao', 'Detalhe', 'OrgaoDestino', 'UnidadeDestino', 'Secretaria', 'situacao']) || '').trim();
  const chaveUnica = `${categoriaPadrao}|${matricula || servidorId || norm(nome)}|${inicio}|${fim}|${tipo}`;
  return { categoria: categoriaPadrao, nome, matricula, cpf, servidorId, tipo, inicio, fim, detalhe, chaveUnica };
}

// Registers occurrences on the matching filiados (matrícula → api id → CPF →
// unique name), deduplicated by chaveUnica, each with a timeline event.
function aplicarOcorrencias(d, ocorrencias) {
  const R = { registradas: 0, tocados: new Set() };
  const pm = new Map(), pe = new Map(), pc = new Map();
  d.filiados.forEach((f) => {
    if (f.matricula) pm.set(chMat(f.matricula), f);
    if (f.apiServidorId) pe.set(String(f.apiServidorId), f);
    if (f.cpf) pc.set(f.cpf, f);
  });
  for (const oc of ocorrencias) {
    let alvo = null;
    if (oc.matricula && pm.has(chMat(oc.matricula))) alvo = pm.get(chMat(oc.matricula));
    else if (oc.servidorId && pe.has(String(oc.servidorId))) alvo = pe.get(String(oc.servidorId));
    else if (oc.cpf && pc.has(oc.cpf)) alvo = pc.get(oc.cpf);
    else if (oc.nome) {
      const mNome = d.filiados.filter((y) => norm(y.name) === norm(oc.nome));
      if (mNome.length === 1) alvo = mNome[0];
    }
    if (!alvo) continue;
    alvo.ocorrenciasApi = alvo.ocorrenciasApi || [];
    if (alvo.ocorrenciasApi.some((prev) => prev.chaveUnica === oc.chaveUnica)) continue;
    alvo.ocorrenciasApi.push(oc);
    R.registradas++;
    R.tocados.add(alvo.id);
    const periodoTxt = [oc.inicio ? fmtD(oc.inicio) : '', oc.fim ? fmtD(oc.fim) : ''].filter(Boolean).join(' a ');
    const det = [oc.tipo, periodoTxt ? 'Período: ' + periodoTxt : '', oc.detalhe].filter(Boolean).join(' · ');
    reg(alvo, 'ocorrencia', `${oc.categoria} registrada na API da Prefeitura`, det);
  }
  return R;
}

// Current-status chip for the ficha/list, derived from active occurrences.
function situacaoAtualDe(ocorrencias, hoje) {
  hoje = hoje || hojeISO();
  const ativa = (ocorrencias || []).filter((oc) => oc.inicio && oc.inicio <= hoje && (!oc.fim || oc.fim >= hoje))
    .sort((a, b) => (b.inicio || '').localeCompare(a.inicio || ''))[0];
  if (!ativa) return '';
  const fmt = (d) => fmtD(d);
  if (ativa.categoria === 'Férias') return ativa.fim ? 'De férias até ' + fmt(ativa.fim) : 'De férias desde ' + fmt(ativa.inicio);
  if (ativa.fim) return `${ativa.categoria} até ${fmt(ativa.fim)}`;
  return `${ativa.categoria} desde ${fmt(ativa.inicio)}`;
}

// ---------------------------------------------------------------------------
// Dashboard (canonical V13c painelDados + the new "afastados agora" signal)
// ---------------------------------------------------------------------------
const fmtPct = (n, t) => (t ? (Math.round(n / t * 1000) / 10).toString().replace('.', ',') + '%' : '0%');
const fmtN = (v) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const somaDias = (iso, n) => {
  const x = new Date(iso + 'T12:00:00');
  x.setDate(x.getDate() + n);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
};

function painelDados(d, hoje, agora, comp) {
  const R = { total: d.filiados.length, Ativo: 0, 'Nova filiação': 0, Pendente: 0, Desligado: 0, 'Não filiado': 0, foraBase: 0, semAut: 0, afastados: 0 };
  const c = { comp, base: 0, ok: 0, nao: 0, faltam: 0 };
  for (const f of d.filiados) {
    R[f.statusFiliacao] = (R[f.statusFiliacao] || 0) + 1;
    if (f.saiuDaBase) R.foraBase++;
    if (FILIADO.includes(f.statusFiliacao)) {
      if (!f.autorizacaoDescontoAssinada) R.semAut++;
      c.base++;
      const z = f.folha && f.folha[comp];
      if (z) { if (z.r === 'ok') c.ok++; else c.nao++; }
    }
    if (situacaoAtualDe(f.ocorrenciasApi, hoje)) R.afastados++;
  }
  c.faltam = c.base - c.ok - c.nao;
  R.filiados = R.Ativo + R['Nova filiação'] + R.Pendente;
  R.conf = c;
  const ag = d.atendimentos, ds = (a) => a.dateStart || '', lim = somaDias(hoje, 7), agd = ag.filter((a) => a.statusAtendimento === 'Agendado');
  R.agHoje = ag.filter((a) => ds(a).slice(0, 10) === hoje).length;
  R.agFuturos = agd.filter((a) => ds(a) >= agora).length;
  R.agVencidos = agd.filter((a) => ds(a) && ds(a) < agora).length;
  R.agSemana = agd.filter((a) => ds(a) >= agora && ds(a).slice(0, 10) <= lim).length;
  return R;
}

// "Recent activity" filter: conferences and status changes only - mass
// import noise is deliberately excluded (V13c rule).
function recentes(d) {
  const ev = [];
  for (const f of d.filiados) {
    for (const h of f.historico || []) {
      if (h.tipo === 'folha' || /^Situação alterada|^Filiado cadastrado/.test(h.titulo)) {
        ev.push({ d: h.data || '', t: h.titulo, id: f.id, n: f.name });
      }
    }
  }
  for (const a of d.atendimentos) {
    if (a.statusAtendimento !== 'Agendado' && a.dateStart) {
      ev.push({ d: a.dateStart, t: 'Atendimento ' + String(a.statusAtendimento).toLowerCase() + ': ' + a.name, id: a.filiadoId, n: (d.filiados.find((f) => f.id === a.filiadoId) || {}).name || '' });
    }
  }
  return ev.sort((x, y) => y.d.localeCompare(x.d)).slice(0, 7);
}

// ---------------------------------------------------------------------------
// CSV interchange (export / model - the V13c wire format, unchanged)
// ---------------------------------------------------------------------------
const COLS = ['name', 'matricula', 'cpf', 'rg', ...CAMPOS.filter((k) => !['name', 'matricula', 'cpf', 'rg'].includes(k)), 'dependentes'];
const depsStr = (f) => (f.dependentes || []).map((d) => [d.name, d.tipoVinculo, d.cpf, d.rg].map((x) => String(x || '').replace(/[:|]/g, ' ').trim()).join(':')).join('|');
const csvCel = (v) => {
  v = String(v ?? '');
  return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
};
const exportarCSV = (d) => '\ufeff' + [COLS.join(';'), ...d.filiados.map((f) => COLS.map((k) => csvCel(k === 'dependentes' ? depsStr(f) : f[k])).join(';'))].join('\r\n');
const modeloCSV = () => '\ufeff' + COLS.join(';') + '\r\n' + ['Maria da Silva', '12345', '529.982.247-25', '1234567', 'Nova filiação', ...Array(COLS.length - 6).fill(''), 'João Silva:Dependente:529.982.247-25:1234567|Ana Silva:Cônjuge::'].map(csvCel).join(';') + '\r\n';

// ---------------------------------------------------------------------------
// Dataset normalization (ajustarDb) and counts
// ---------------------------------------------------------------------------
function ajustarDb(d) {
  d.importacoes = d.importacoes || [];
  d.filiados = d.filiados || [];
  d.atendimentos = d.atendimentos || [];
  d.filiados.forEach((f) => {
    f.dependentes = f.dependentes || [];
    f.historico = f.historico || [];
    f.ocorrenciasApi = f.ocorrenciasApi || [];
    f.dependentes.forEach((x) => {
      if (/^Dependente/.test(x.tipoVinculo)) x.tipoVinculo = 'Dependente';
    });
  });
  return d;
}

const cont = (d) => ({
  filiados: d.filiados.length,
  dependentes: d.filiados.reduce((n, f) => n + (f.dependentes || []).length, 0),
  atendimentos: d.atendimentos.length,
  eventosHistorico: d.filiados.reduce((n, f) => n + (f.historico || []).length, 0)
});

const API = {
VERSAO, STATUS: STATUS_LIST, REGIMES, MOTIVOS, MOTIVOS_DESC, MODAL, SETORES, STAT_AT, VINC, FILIADO,
  SECOES, CAMPOS, CATALOGO,
  uid, agoraLocal, hojeISO, fmtD, fmtDT, competenciaPadrao, norm, deepClone, limparMemo,
  chave, cmpNome, getF, definirDataset, deb,
  titulo, dg, maskFone, maskCep, maskCpf, cpfOk, normComp, logr, cidUf, lev,
  normMat, chMat, cmpComp, dataISO, mapRegime, colv, extrairArray, reg,
  norm1, canonValor, usados, novoFiliado, validarPayload,
  COLS, depsStr, csvCel, exportarCSV, modeloCSV,
  lerLinhas, lerLinhasApi, consolidar, mesclarBase, parseDeps, mesclarCSV, parseCSV,
  conferirFolha, desfazerFolha,
  normalizarOcorrencia, aplicarOcorrencias, situacaoAtualDe,
  fmtPct, fmtN, somaDias, painelDados, recentes, ajustarDb, cont
};
export default API;
