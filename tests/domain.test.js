// Domain contract tests - behavior spec ported from the V16 reference suite.

import test from 'node:test';
import assert from 'node:assert/strict';
import D from '../public/js/domain.js';

const CPF1 = '529.982.247-25', CPF2 = '111.444.777-35';
const lin = (o) => ({
  ServidorNome: 'MARIA DA SILVA', Matricula: '100', ServidorCpf: '***.*29.978-**',
  QuadroNome: 'Estatutário', LotacaoNome: 'SECRETARIA MUNICIPAL DE EDUCAÇÃO',
  CargoNome: 'PROFESSOR', DataAdmissao: '15/03/2018', Mes: '10', Ano: '2026', ...o
});
const base = () => ({ filiados: [], atendimentos: [], importacoes: [] });
const hojeISO = () => D.agoraLocal().slice(0, 10);
// The canonical consolidated fixture from the V13c suite: 3 unique servers.
const consFull = () => {
  const { regs } = D.lerLinhas([
    lin({}), lin({}), lin({}), lin({ Matricula: '200', CargoNome: 'PROFESSOR PB II' }),
    lin({ ServidorNome: 'JOÃO PEREIRA', Matricula: '300', QuadroNome: 'Comissionado', ServidorCpf: CPF2 }),
    lin({ ServidorNome: '' })
  ]);
  return D.consolidar(regs);
};

test('utilidades: uid gera ids únicos em 20.000 chamadas', () => {
  const s = new Set();
  for (let i = 0; i < 2e4; i++) s.add(D.uid());
  assert.equal(s.size, 2e4);
});

test('utilidades: CPF válido e inválido', () => {
  assert.ok(D.cpfOk(CPF1));
  assert.ok(!D.cpfOk('111.111.111-11'));
  assert.ok(!D.cpfOk('***.*29.978-**'));
});

test('utilidades: competência padrão = mês anterior (inclusive virada de ano)', () => {
  assert.equal(D.competenciaPadrao(new Date(2026, 10, 22)), '10/2026');
  assert.equal(D.competenciaPadrao(new Date(2027, 0, 5)), '12/2026');
});

test('utilidades: matrícula tolerante (zeros à esquerda, hífen e caixa)', () => {
  assert.equal(D.chMat('0012-a'), D.chMat('12A'));
});

test('utilidades: data do Excel não desliza um dia (fuso)', () => {
  for (const d of [new Date('2018-03-15T00:00:00Z'), new Date(2018, 2, 15), new Date('2018-03-15T03:00:00Z'), new Date('2018-03-14T23:59:30Z')]) {
    assert.equal(D.dataISO(d), '2018-03-15');
  }
});

test('utilidades: busca por CPF sem pontuação', () => {
  const f = { name: 'Ana', cpf: CPF1 };
  assert.ok(D.chave(f).includes(D.norm('52998224725')));
  assert.ok(D.chave(f).includes(D.norm(CPF1)));
});

test('planilha: cargos em CAIXA ALTA preservam algarismos romanos', () => {
  const { regs } = D.lerLinhas([{ ServidorNome: 'A B', CargoNome: 'PROFESSOR PB II', LotacaoNome: 'EMEF NÍVEL III' }]);
  assert.equal(regs[0].cargo, 'Professor Pb II');
});

test('planilha: rubricas viram 1 registro por matrícula; mesmo nome com 2 matrículas = 2 cadastros', () => {
  const { regs } = D.lerLinhas([lin({}), lin({}), lin({}), lin({ Matricula: '200', CargoNome: 'PROFESSOR PB II' }), lin({ ServidorNome: 'JOÃO PEREIRA', Matricula: '300', QuadroNome: 'Comissionado', ServidorCpf: CPF2 }), lin({ ServidorNome: '' })]);
  const cons = D.consolidar(regs);
  assert.equal(cons.length, 3);
  assert.equal(cons.filter((x) => x.name === 'Maria da Silva').length, 2);
  assert.equal(cons.find((x) => x.matricula === '100').rubricas, 3);
});

test('planilha: CPF mascarado vira vazio; CPF válido é mantido; linha sem nome é descartada', () => {
  const { regs, st } = D.lerLinhas([lin({}), lin({}), lin({}), lin({ Matricula: '200', CargoNome: 'PROFESSOR PB II' }), lin({ ServidorNome: 'JOÃO PEREIRA', Matricula: '300', QuadroNome: 'Comissionado', ServidorCpf: CPF2 }), lin({ ServidorNome: '' })]);
  const cons = D.consolidar(regs);
  assert.equal(cons.find((x) => x.matricula === '100').cpf, '');
  assert.equal(cons.find((x) => x.matricula === '300').cpf, CPF2);
  assert.equal(st.semNome, 1);
  assert.equal(st.cpfMasc, 4);
});

test('planilha: quadro não mapeado é registrado e regime fica vazio', () => {
  const { regs, st } = D.lerLinhas([lin({ ServidorNome: 'JOÃO PEREIRA', Matricula: '300', QuadroNome: 'Comissionado', ServidorCpf: CPF2 })]);
  const cons = D.consolidar(regs);
  assert.ok(st.quadros.has('Comissionado'));
  assert.equal(cons.find((x) => x.matricula === '300').regime, '');
});

test('merge: primeira importação - novos como "Não filiado", com data de importação e histórico', () => {
  const d = base();
  const R = D.mesclarBase(d, consFull(), {});
  assert.equal(R.novos, 3);
  assert.ok(d.filiados.every((f) => f.statusFiliacao === 'Não filiado' && f.dataImportacaoPrefeitura && f.historico.length === 1));
  assert.equal(d.importacoes.length, 1);
  assert.equal(d.importacoes[0].competencia, '10/2026');
  assert.ok(d.filiados.every((f) => f.autorizacaoDescontoAssinada === false));
});

test('merge: reimportar é idempotente (0 novos, 0 duplicados, 0 campos alterados)', () => {
  const d = base();
  const cons = consFull();
  D.mesclarBase(d, cons, {});
  const R = D.mesclarBase(d, cons, {});
  assert.equal(R.novos, 0);
  assert.equal(R.enriquecidos, 0);
  assert.equal(d.filiados.length, 3);
});

test('merge: nunca apaga nem sobrescreve campo preenchido; só completa vazios', () => {
  const d = base();
  d.filiados.push({
    id: 'x', name: 'Maria Silva Souza', matricula: '0100', cpf: CPF1, rg: '123', email: 'm@x.com',
    telefoneCelular: '(27) 99999-0000', statusFiliacao: 'Ativo', competenciaUltimoDesconto: '09/2026',
    cargo: 'Professora Regente', secretariaLotacao: '', dependentes: [{ name: 'Filho' }], historico: [],
    autorizacaoDescontoAssinada: true, dataAutorizacao: '2026-01-10'
  });
  const cons = consFull();
  const antes = JSON.parse(JSON.stringify(d.filiados[0]));
  const R = D.mesclarBase(d, cons, {});
  const f = d.filiados[0];
  for (const k of Object.keys(antes)) {
    if (antes[k] !== '' && antes[k] !== undefined && k !== 'historico') {
      assert.deepStrictEqual(f[k], antes[k], 'campo alterado: ' + k);
    }
  }
  assert.equal(f.statusFiliacao, 'Ativo');
  assert.equal(f.cargo, 'Professora Regente');
  assert.equal(f.secretariaLotacao, 'Secretaria Municipal de Educação');
  assert.equal(f.regime, 'Estatutário');
  assert.equal(R.novos, 2);
  assert.equal(d.filiados.length, 3);
});

test('merge: matrícula com zero à esquerda casa com o cadastro existente (sem duplicar)', () => {
  const d = base();
  d.filiados.push({ id: 'x', name: 'Maria', matricula: '00100', statusFiliacao: 'Ativo', dependentes: [], historico: [] });
  const { regs } = D.lerLinhas([lin({})]);
  D.mesclarBase(d, D.consolidar(regs).filter((x) => x.matricula === '100'), {});
  assert.equal(d.filiados.length, 1);
});

test('merge: CPF de outra pessoa é recusado e relatado; mesmo nome (2ª matrícula) pode repetir o CPF', () => {
  const d = base();
  d.filiados.push({ id: 'a', name: 'Pedro Outro', matricula: '9', cpf: CPF2, statusFiliacao: 'Ativo', dependentes: [], historico: [] });
  const { regs } = D.lerLinhas([lin({ ServidorNome: 'JOÃO PEREIRA', Matricula: '300', QuadroNome: 'Comissionado', ServidorCpf: CPF2 })]);
  const cons = D.consolidar(regs);
  const R = D.mesclarBase(d, cons, {});
  assert.equal(d.filiados.find((f) => f.matricula === '300').cpf, '');

  const d2 = base();
  d2.filiados.push({ id: 'a', name: 'João Pereira', matricula: '9', cpf: CPF2, statusFiliacao: 'Ativo', dependentes: [], historico: [] });
  D.mesclarBase(d2, cons, {});
  assert.equal(d2.filiados.find((f) => f.matricula === '300').cpf, CPF2);
});

test('merge: detecta quem saiu da base (inclusive filiado cadastrado à mão), sem mudar situação; limpa ao voltar', () => {
  const d = base();
  const cons = consFull();
  D.mesclarBase(d, cons, {});
  d.filiados.push({ id: 'm', name: 'Carlos Filiado', matricula: '777', statusFiliacao: 'Ativo', dependentes: [], historico: [] });
  d.filiados.push({ id: 'dl', name: 'Ex Desligado', matricula: '888', statusFiliacao: 'Desligado', dependentes: [], historico: [] });
  let R = D.mesclarBase(d, cons.filter((x) => x.matricula !== '300'), { detectarSaida: true });
  assert.equal(R.saiu, 2);
  assert.ok(d.filiados.find((f) => f.matricula === '777').saiuDaBase);
  assert.ok(d.filiados.find((f) => f.matricula === '300').saiuDaBase);
  assert.ok(!d.filiados.find((f) => f.matricula === '888').saiuDaBase);
  assert.equal(d.filiados.find((f) => f.matricula === '777').statusFiliacao, 'Ativo');
  R = D.mesclarBase(d, cons, { detectarSaida: true });
  assert.equal(R.voltou, 1);
  assert.ok(!d.filiados.find((f) => f.matricula === '300').saiuDaBase);
});

test('merge: sem a opção marcada, ninguém é sinalizado como fora da base', () => {
  const d = base();
  const { regs } = D.lerLinhas([lin({}), lin({}), lin({})]);
  const cons = D.consolidar(regs);
  D.mesclarBase(d, cons, {});
  assert.equal(D.mesclarBase(d, cons.slice(0, 1), {}).saiu, 0);
});

test('sync API: rastreia mudança de cargo e de lotação quando a opção está ligada', () => {
  const d = base();
  d.filiados.push({ id: 'x', name: 'Maria da Silva', matricula: '100', cargo: 'Professor', secretariaLotacao: 'SEMED', setorTrabalho: 'SEMED', statusFiliacao: 'Ativo', dependentes: [], historico: [] });
  const { regs } = D.lerLinhas([lin({ CargoNome: 'PROFESSOR PB II', LotacaoNome: 'SESA' })]);
  const cons = D.consolidar(regs);
  const R = D.mesclarBase(d, cons, { rastrearMudancasFuncionais: true });
  const f = d.filiados[0];
  assert.equal(R.mudancasCargo, 1);
  assert.equal(R.mudancasLotacao, 1);
  assert.equal(f.cargo, 'Professor Pb II');
  assert.equal(f.secretariaLotacao, 'Sesa');
  const titulos = f.historico.map((h) => h.titulo).join(' | ');
  assert.ok(/Cargo alterado: Professor → Professor Pb II/.test(titulos));
  assert.ok(/Lotação alterada: SEMED → Sesa/.test(titulos));
  assert.ok(f.historico.some((h) => h.tipo === 'cargo'));
  assert.ok(f.historico.some((h) => h.tipo === 'lotacao'));
  // campos pessoais continuam intactos (só completa vazios)
  assert.equal(f.statusFiliacao, 'Ativo');
});

test('sync API: sem a opção, cargo preenchido nunca é sobrescrito (contrato V13c)', () => {
  const d = base();
  d.filiados.push({ id: 'x', name: 'Maria da Silva', matricula: '100', cargo: 'Professora Regente', secretariaLotacao: 'SEMED', setorTrabalho: 'SEMED', statusFiliacao: 'Ativo', dependentes: [], historico: [] });
  const { regs } = D.lerLinhas([lin({ CargoNome: 'PROFESSOR PB II' })]);
  const R = D.mesclarBase(d, D.consolidar(regs), {});
  const f = d.filiados[0];
  assert.equal(f.cargo, 'Professora Regente');
  assert.equal(R.mudancasCargo, 0);
});

test('csv: células vazias nunca limpam dados nem dependentes, nem mudam a situação', () => {
  const d = base();
  d.filiados.push({ id: 'a', name: 'Ana Lima', matricula: '1', cpf: CPF1, email: 'ana@x.com', telefoneCelular: '(27) 99999-0000', statusFiliacao: 'Ativo', cargo: 'Professora', dependentes: [{ name: 'Bia', cpf: '', rg: '', tipoVinculo: 'Dependente' }], historico: [], autorizacaoDescontoAssinada: true });
  const H = 'name;matricula;cpf;email;telefoneCelular;statusFiliacao;cargo;dependentes'.split(';');
  const R = D.mesclarCSV(d, [['Ana Lima', '1', '', '', '', '', '', '']], H);
  const f = d.filiados[0];
  assert.equal(f.email, 'ana@x.com');
  assert.equal(f.statusFiliacao, 'Ativo');
  assert.equal(f.dependentes.length, 1);
  assert.equal(f.cpf, CPF1);
  assert.equal(R.iguais, 1);
});

test('csv: valores preenchidos enriquecem; dependentes são somados sem duplicar', () => {
  const d = base();
  d.filiados.push({ id: 'a', name: 'Ana Lima', matricula: '1', cpf: CPF1, email: 'ana@x.com', telefoneCelular: '(27) 99999-0000', statusFiliacao: 'Ativo', cargo: 'Professora', dependentes: [{ name: 'Bia', cpf: '', rg: '', tipoVinculo: 'Dependente' }], historico: [], autorizacaoDescontoAssinada: true });
  const H = 'name;matricula;cpf;email;telefoneCelular;statusFiliacao;cargo;dependentes'.split(';');
  D.mesclarCSV(d, [['Ana Lima', '1', '', '', '', '', 'Professora PB II', 'Bia:Dependente::|Leo:Dependente::']], H);
  const f = d.filiados[0];
  assert.equal(f.cargo, 'Professora PB II');
  assert.equal(f.dependentes.length, 2);
});

test('csv: dado inválido é ignorado e relatado por linha (não é gravado)', () => {
  const d = base();
  d.filiados.push({ id: 'a', name: 'Ana Lima', matricula: '1', cpf: CPF1, email: 'ana@x.com', telefoneCelular: '(27) 99999-0000', statusFiliacao: 'Ativo', cargo: 'Professora', dependentes: [{ name: 'Bia', cpf: '', rg: '', tipoVinculo: 'Dependente' }], historico: [], autorizacaoDescontoAssinada: true });
  const H = 'name;matricula;cpf;email;telefoneCelular;statusFiliacao;cargo;dependentes'.split(';');
  const R = D.mesclarCSV(d, [['Bruno Reis', '2', '111.111.111-11', 'email-ruim', '', '', '', '']], H);
  const f = d.filiados[1];
  assert.equal(f.cpf, '');
  assert.equal(f.email, '');
  assert.ok(R.erros.length >= 2 && /Linha 2/.test(R.erros[0]));
});

test('csv: reimportar o mesmo CSV não duplica (matrícula) e CPF de outra pessoa é recusado', () => {
  const d = base();
  d.filiados.push({ id: 'a', name: 'Ana Lima', matricula: '1', cpf: CPF1, email: 'ana@x.com', telefoneCelular: '(27) 99999-0000', statusFiliacao: 'Ativo', cargo: 'Professora', dependentes: [{ name: 'Bia', cpf: '', rg: '', tipoVinculo: 'Dependente' }], historico: [], autorizacaoDescontoAssinada: true });
  const H = 'name;matricula;cpf;email;telefoneCelular;statusFiliacao;cargo;dependentes'.split(';');
  const rows = [['Carla Dias', '3', CPF2, '', '', '', '', '']];
  D.mesclarCSV(d, rows, H);
  D.mesclarCSV(d, rows, H);
  assert.equal(d.filiados.length, 2);
  const R = D.mesclarCSV(d, [['Outra Pessoa', '4', CPF2, '', '', '', '', '']], H);
  assert.ok(R.erros.some((e) => /pertence a Carla/.test(e)));
  assert.equal(d.filiados[2].cpf, '');
});

// ----- Conferência de folha (máquina de estados, agora transacional no servidor) -----
const mkConf = () => {
  const d = base();
  d.filiados.push({ id: 'a', name: 'Ana Lima', statusFiliacao: 'Pendente', competenciaUltimoDesconto: '08/2026', dependentes: [], historico: [] });
  D.definirDataset(d);
  return d;
};

test('conferência: grava resultado por competência e sobrevive a "reabrir"', () => {
  const d = mkConf();
  const r1 = D.conferirFolha('a', '10/2026', true);
  assert.ok(r1.ok);
  const f = D.getF('a');
  assert.equal(f.folha['10/2026'].r, 'ok');
  assert.equal(f.statusFiliacao, 'Ativo');
  assert.equal(f.competenciaUltimoDesconto, '10/2026');
  assert.ok(f.historico.some((h) => h.titulo === 'Desconto confirmado — 10/2026'));
});

test('conferência: competência mais antiga não regride a "última competência"', () => {
  mkConf();
  D.conferirFolha('a', '10/2026', true);
  D.conferirFolha('a', '09/2026', true);
  const f = D.getF('a');
  assert.equal(f.competenciaUltimoDesconto, '10/2026');
  assert.equal(f.folha['09/2026'].r, 'ok');
});

test('conferência: desfazer na sessão restaura situação, competência e remove o registro', () => {
  mkConf();
  D.conferirFolha('a', '10/2026', true);
  const r = D.conferirFolha('a', '11/2026', true);
  assert.equal(D.getF('a').competenciaUltimoDesconto, '11/2026');
  const nHist = D.getF('a').historico.length;
  const u = D.desfazerFolha('a', '11/2026', r.snap);
  assert.ok(u.ok && u.modo === 'completo');
  const f = D.getF('a');
  assert.equal(f.competenciaUltimoDesconto, '10/2026');
  assert.ok(!f.folha['11/2026']);
  assert.equal(f.historico.length, nHist - 1);
});

test('conferência: desfazer marcação anterior remove só a marcação (situação preservada)', () => {
  mkConf();
  D.conferirFolha('a', '10/2026', true);
  const u = D.desfazerFolha('a', '10/2026', null);
  assert.ok(u.ok && u.modo === 'marcacao');
  const f = D.getF('a');
  assert.ok(!f.folha['10/2026']);
  assert.equal(f.statusFiliacao, 'Ativo');
});

test('conferência: não descontou com motivo torna Pendente e registra o motivo', () => {
  mkConf();
  D.conferirFolha('a', '10/2026', true);
  const r = D.conferirFolha('a', '11/2026', false, 'Sem desconto na folha / falta');
  assert.ok(r.ok);
  const f = D.getF('a');
  assert.equal(f.statusFiliacao, 'Pendente');
  assert.equal(f.motivoPendencia, 'Sem desconto na folha / falta');
  assert.equal(f.folha['11/2026'].r, 'nao');
  assert.ok(f.historico.some((h) => /Motivo: Sem desconto na folha \/ falta/.test(h.detalhe)));
});

test('conferência: motivo "Outro: texto" grava "Outro" no cadastro e o texto no histórico', () => {
  mkConf();
  D.conferirFolha('a', '10/2026', true);
  D.conferirFolha('a', '11/2026', false, 'Outro: férias');
  const f = D.getF('a');
  assert.equal(f.motivoPendencia, 'Outro');
  assert.ok(f.historico.some((h) => /Motivo: Outro: férias/.test(h.detalhe)));
});

test('conferência: Nova filiação não descontada segue aguardando o 1º desconto, sem motivo', () => {
  const d = base();
  const nf = D.novoFiliado();
  nf.id = 'n';
  nf.name = 'Nino Novo';
  nf.statusFiliacao = 'Nova filiação';
  d.filiados.push(nf);
  D.definirDataset(d);
  const r = D.conferirFolha('n', '10/2026', false);
  assert.ok(r.ok);
  const f = D.getF('n');
  assert.equal(f.statusFiliacao, 'Nova filiação');
  assert.equal(f.motivoPendencia, '');
  assert.equal(f.folha['10/2026'].r, 'nao');
  assert.ok(f.historico.some((h) => h.detalhe === 'Segue como Nova filiação, aguardando o 1º desconto'));
});

test('conferência: motivo ausente em "não descontou" de filiado ativo é recusado', () => {
  mkConf();
  D.conferirFolha('a', '10/2026', true);
  const r = D.conferirFolha('a', '11/2026', false, '');
  assert.ok(!r.ok);
  assert.equal(D.getF('a').statusFiliacao, 'Ativo');
});

// ----- Painel (cálculos canônicos) -----
const F = (st, o = {}) => ({ id: D.uid(), name: 'Servidor ' + D.uid().slice(0, 4), statusFiliacao: st, dependentes: [], historico: [], autorizacaoDescontoAssinada: true, ...o });
const mkPainel = () => {
  const d = { filiados: [], atendimentos: [], importacoes: [] };
  d.filiados.push(F('Ativo', { folha: { '10/2026': { r: 'ok' } } }), F('Ativo', { folha: { '10/2026': { r: 'ok' } } }), F('Ativo', { autorizacaoDescontoAssinada: false }), F('Nova filiação', { autorizacaoDescontoAssinada: false }), F('Pendente', { folha: { '10/2026': { r: 'nao' } }, saiuDaBase: '2026-11-01' }));
  for (let i = 0; i < 5; i++) d.filiados.push(F('Não filiado'));
  d.filiados.push(F('Desligado'));
  const A = (dt, st) => ({ id: D.uid(), filiadoId: d.filiados[0].id, name: 'Assunto', setor: 'Secretaria', dateStart: dt, statusAtendimento: st });
  d.atendimentos.push(A('2026-11-22T09:00', 'Agendado'), A('2026-11-22T15:00', 'Agendado'), A('2026-11-28T09:00', 'Agendado'), A('2026-12-10T09:00', 'Agendado'), A('2026-11-22T08:00', 'Realizado'));
  return d;
};

test('painel: contas, taxa de filiação, fora da base e sem autorização', () => {
  const P = D.painelDados(mkPainel(), '2026-11-22', '2026-11-22T10:00', '10/2026');
  assert.equal(P.total, 11);
  assert.equal(P.filiados, 5);
  assert.equal(P['Não filiado'], 5);
  assert.equal(P.Desligado, 1);
  assert.equal(D.fmtPct(P.filiados, P.total), '45,5%');
  assert.equal(P.foraBase, 1);
  assert.equal(P.semAut, 2);
});

test('painel: formatação (porcentagem com vírgula, divisão por zero, milhar com ponto)', () => {
  assert.equal(D.fmtPct(1, 3), '33,3%');
  assert.equal(D.fmtPct(0, 0), '0%');
  assert.equal(D.fmtPct(5, 5), '100%');
  assert.equal(D.fmtN(1234567), '1.234.567');
  assert.equal(D.fmtN(12), '12');
});

test('painel: conferência da competência (descontou / não descontou / faltam)', () => {
  const c = D.painelDados(mkPainel(), '2026-11-22', '2026-11-22T10:00', '10/2026').conf;
  assert.deepStrictEqual([c.base, c.ok, c.nao, c.faltam], [5, 2, 1, 2]);
  const o = D.painelDados(mkPainel(), '2026-11-22', '2026-11-22T10:00', '11/2026').conf;
  assert.equal(o.faltam, 5);
});

test('painel: agenda (hoje, à frente, vencidos, próximos 7 dias) e somaDias na virada de ano', () => {
  const P = D.painelDados(mkPainel(), '2026-11-22', '2026-11-22T10:00', '10/2026');
  assert.deepStrictEqual([P.agHoje, P.agFuturos, P.agVencidos, P.agSemana], [3, 3, 1, 2]);
  assert.equal(D.somaDias('2026-12-28', 7), '2027-01-04');
});

test('painel: últimas movimentações ignoram o ruído de importação em massa e ordenam por data', () => {
  const d = { filiados: [], atendimentos: [], importacoes: [] };
  for (let i = 0; i < 60; i++) {
    d.filiados.push(F('Não filiado', {
      historico: [
        { data: '2026-11-22T12:00', tipo: 'cadastro', titulo: 'Importado da base da Prefeitura', detalhe: '' },
        { data: '2026-11-22T12:00', tipo: 'situacao', titulo: 'Não consta na base da Prefeitura', detalhe: '' }
      ]
    }));
  }
  d.filiados.push(F('Ativo', {
    name: 'Ana Lima',
    historico: [
      { data: '2026-11-05T10:15', tipo: 'folha', titulo: 'Desconto confirmado — 10/2026', detalhe: '' },
      { data: '2026-11-20T09:00', tipo: 'situacao', titulo: 'Situação alterada: Pendente → Ativo', detalhe: '' }
    ]
  }));
  const r = D.recentes(d);
  assert.equal(r.length, 2);
  assert.ok(r[0].t.startsWith('Situação alterada') && r[1].t.startsWith('Desconto'));
});

// ----- Validação da ficha (regras do V13c, agora server-side) -----
const ctx = () => ({ outroMatricula: null, outroCpf: null, canon: (k, v) => v });

test('validação: nome completo, e-mail, telefone, CEP, competência e datas', () => {
  const r = D.validarPayload({
    name: 'ana', email: 'ruim', telefoneCelular: '123', enderecoCep: '123',
    competenciaUltimoDesconto: '13/2026', dataAutorizacao: '2099-01-01', statusFiliacao: 'Ativo'
  }, null, ctx());
  assert.ok(r.er.some((e) => /nome completo/i.test(e)));
  assert.ok(r.er.some((e) => /e-mail/i.test(e)));
  assert.ok(r.er.some((e) => /telefone/i.test(e)));
  assert.ok(r.er.some((e) => /CEP/i.test(e)));
  assert.ok(r.er.some((e) => /competência/i.test(e)));
  assert.ok(r.er.some((e) => /futura/i.test(e)));
});

test('validação: matrícula e CPF únicos (mesmo CPF permitido quando o nome é o mesmo)', () => {
  const c = { outroMatricula: { name: 'Maria da Silva' }, outroCpf: { name: 'Pedro Outro' }, canon: (k, v) => v };
  const r = D.validarPayload({ name: 'Maria da Silva', matricula: '00100', cpf: CPF2, statusFiliacao: 'Ativo' }, 'eu', c);
  assert.ok(r.er.some((e) => /matrícula 00100 já pertence a Maria da Silva/i.test(e)));
  assert.ok(r.er.some((e) => /CPF .* já pertence a Pedro Outro/i.test(e)));
  const c2 = { outroMatricula: null, outroCpf: { name: 'Maria da Silva' }, canon: (k, v) => v };
  const r2 = D.validarPayload({ name: 'Maria da Silva', cpf: CPF2, statusFiliacao: 'Ativo' }, 'eu', c2);
  assert.ok(!r2.er.some((e) => /CPF/.test(e)));
});

test('validação: autorização sem data, dependente sem nome, CPF inválido e 2 cônjuge', () => {
  const r = D.validarPayload({
    name: 'Ana Lima', statusFiliacao: 'Ativo', autorizacaoDescontoAssinada: true,
    dependentes: [
      { name: '', tipoVinculo: 'Cônjuge', cpf: '111.111.111-11', rg: '' },
      { name: 'Bia', tipoVinculo: 'Cônjuge', cpf: CPF1, rg: '' }
    ]
  }, null, ctx());
  assert.ok(r.er.some((e) => /data da assinatura/i.test(e)));
  assert.ok(r.er.some((e) => /nome do dependente/i.test(e)));
  assert.ok(r.er.some((e) => /CPF inválido/i.test(e)));
  assert.ok(r.er.some((e) => /um cônjuge/i.test(e)));
  const n = r.n;
  assert.equal(n.motivoPendencia, '');
  assert.equal(n.dependentes.length, 2);
});

// ----- Ocorrências da API (férias, licenças, cessões) -----
test('ocorrências: casam por matrícula, deduplicam por chave única e entram no histórico', () => {
  const d = base();
  d.filiados.push({ id: 'a', name: 'Maria da Silva', matricula: '000100.01', statusFiliacao: 'Ativo', dependentes: [], historico: [] });
  D.definirDataset(d);
  const oc = D.normalizarOcorrencia({ idtrServidor: '7', trServidorDesc: '000100.01', DataInicio: '2026-01-10', DataTermino: '2026-01-25', Tipo: 'Férias 1º período' }, 'Férias');
  assert.equal(oc.chaveUnica, 'Férias|000100.01|2026-01-10|2026-01-25|Férias 1º período');
  let R = D.aplicarOcorrencias(d, [oc, { ...oc }]);
  assert.equal(R.registradas, 1);
  const f = D.getF('a');
  assert.equal(f.ocorrenciasApi.length, 1);
  assert.ok(f.historico.some((h) => /Férias registrada/.test(h.titulo) && /10\/01\/2026 a 25\/01\/2026/.test(h.detalhe)));
  R = D.aplicarOcorrencias(d, [oc]);
  assert.equal(R.registradas, 0);
});

test('ocorrências: situação atual derivada (férias em curso, licença sem fim, nada ativo)', () => {
  const ferias = { categoria: 'Férias', tipo: 'Férias', inicio: '2026-01-10', fim: '2026-01-25' };
  const licenca = { categoria: 'Licença/Afastamento', tipo: 'Licença médica', inicio: '2026-03-01', fim: '' };
  assert.equal(D.situacaoAtualDe([ferias], '2026-01-15'), 'De férias até 25/01/2026');
  assert.equal(D.situacaoAtualDe([licenca], '2026-03-10'), 'Licença/Afastamento desde 01/03/2026');
  assert.equal(D.situacaoAtualDe([ferias], '2026-02-10'), '');
  assert.equal(D.situacaoAtualDe([], '2026-02-10'), '');
});

test('painel: servidores afastados agora entram nos pontos de atenção', () => {
  const d = mkPainel();
  d.filiados[0].ocorrenciasApi = [{ categoria: 'Férias', tipo: 'Férias', inicio: '2026-11-20', fim: '2026-11-25' }];
  D.definirDataset(d);
  const P = D.painelDados(d, '2026-11-22', '2026-11-22T10:00', '10/2026');
  assert.equal(P.afastados, 1);
});
