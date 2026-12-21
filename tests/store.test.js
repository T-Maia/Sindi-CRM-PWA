import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDb } from '../public/js/idb.js';
import { LocalRepo } from '../public/js/store.js';
import { createLocalApi } from '../public/js/local-api.js';
import D from '../public/js/domain.js';

const ITER = 1000;
const CPF1 = '529.982.247-25';

async function novoRepo() {
  const repo = new LocalRepo({ db: createMemoryDb(), iteracoes: ITER });
  await repo.init();
  const r = await repo.setupInicial({ nome: 'Secretária', login: 'admin', senha: 'senha-admin-1' });
  assert.ok(r.ok, JSON.stringify(r));
  return repo;
}

async function apiDe(repo, prefeitura) {
  return createLocalApi({ repo, prefeitura });
}

const req = async (api, rota, { method = 'GET', corpo, headers, body } = {}) => {
  const opts = { method, headers: headers || {} };
  if (corpo !== undefined) { opts.body = JSON.stringify(corpo); opts.headers['Content-Type'] = 'application/json'; }
  if (body !== undefined) opts.body = body;
  const r = await api(rota, opts);
  let j = null;
  try { j = await r.json(); } catch {}
  return { status: r.status, ok: r.ok, j };
};

const payloadFiliado = (o = {}) => ({
  name: 'Ana Lima Souza', cpf: CPF1, statusFiliacao: 'Ativo', matricula: '100',
  cargo: 'Professora', secretariaLotacao: 'SEMED', ...o
});

test('setup inicial cria admin admin, criptografa PII no IndexedDB e valida login', async () => {
  const db = createMemoryDb();
  const repo = new LocalRepo({ db, iteracoes: ITER });
  await repo.init();
  assert.equal(repo.temUsuarios(), false);
  assert.equal((await repo.setupInicial({ nome: 'Secretária', login: 'admin', senha: 'senha-admin-1' })).ok, true);
  assert.equal(repo.temUsuarios(), true);
  assert.equal((await repo.autenticar('admin', 'errada')).ok, false);
  repo.bloquear();
  const ok = await repo.autenticar('ADMIN', 'senha-admin-1');
  assert.equal(ok.ok, true);
  assert.equal(ok.usuario.papel, 'admin');
  await repo.createFiliado(payloadFiliado());
  const raw = await db.get('filiados', [...repo.filiados.keys()][0]);
  assert.ok(!JSON.stringify(raw).includes(CPF1), 'CPF não pode aparecer em claro no IndexedDB');
  const full = repo.getFiliadoFull([...repo.filiados.keys()][0]);
  assert.equal(full.cpf, CPF1);
  assert.equal(full.statusFiliacao, 'Ativo');
});

test('troca de senha própria e reset pelo admin preservam os dados', async () => {
  const repo = await novoRepo();
  await repo.criarUsuario({ nome: 'Beto', login: 'beto', senha: 'senha-beto-1', papel: 'colaborador' });
  assert.equal((await repo.trocarSenhaPropria(repo.usuario.id, 'errada', 'nova-senha-1')).er[0], 'Senha atual incorreta');
  assert.equal((await repo.trocarSenhaPropria(repo.usuario.id, 'senha-admin-1', 'nova-senha-1')).ok, true);
  await repo.createFiliado(payloadFiliado({ name: 'Dado Protegido' }));
  repo.bloquear();
  assert.equal((await repo.autenticar('admin', 'senha-admin-1')).ok, false);
  assert.equal((await repo.autenticar('admin', 'nova-senha-1')).ok, true);
  assert.equal([...repo.filiados.values()][0].name, 'Dado Protegido');

  const beto = repo.usuarioPorLogin('beto');
  assert.equal((await repo.definirSenha(beto.id, 'outra-senha-2')).ok, true);
  repo.bloquear();
  assert.equal((await repo.autenticar('beto', 'senha-beto-1')).ok, false);
  assert.equal((await repo.autenticar('beto', 'outra-senha-2')).ok, true);
  assert.equal([...repo.filiados.values()][0].name, 'Dado Protegido');
});

test('último admin ativo não pode ser rebaixado nem desativado', async () => {
  const repo = await novoRepo();
  const admin = repo.usuarioPorLogin('admin');
  assert.match((await repo.editarUsuario(admin.id, { papel: 'colaborador' })).er[0], /último administrador/);
  assert.match((await repo.editarUsuario(admin.id, { ativo: false })).er[0], /último administrador/);
  const r = await repo.criarUsuario({ nome: 'Segunda Admin', login: 'admin2', senha: 'senha-admin-2', papel: 'admin' });
  assert.ok(r.ok);
  assert.equal((await repo.editarUsuario(admin.id, { papel: 'colaborador' })).ok, true);
});

test('matriz de permissões: colaborador e consulta são barrados nas rotas restritas', async () => {
  const repo = await novoRepo();
  const apiAdmin = await apiDe(repo);
  await req(apiAdmin, '/api/crm/usuarios', { method: 'POST', corpo: { nome: 'Colab', login: 'colab', senha: 'senha-colab-1', papel: 'colaborador' } });
  await req(apiAdmin, '/api/crm/usuarios', { method: 'POST', corpo: { nome: 'Consulta', login: 'consulta', senha: 'senha-consulta-1', papel: 'leitura' } });
  await repo.logout();

  const api = await apiDe(repo);
  assert.equal((await req(api, '/api/auth/login', { method: 'POST', corpo: { login: 'colab', senha: 'senha-colab-1' } })).status, 200);
  const criado = await req(api, '/api/crm/filiados', { method: 'POST', corpo: payloadFiliado() });
  assert.equal(criado.status, 201);
  assert.equal((await req(api, '/api/crm/filiados/' + criado.j.id, { method: 'DELETE' })).status, 403);
  assert.equal((await req(api, '/api/crm/importar/csv', { method: 'POST', corpo: { csv: 'name;matricula' } })).status, 403);
  assert.equal((await req(api, '/api/crm/backups')).status, 403);
  assert.equal((await req(api, '/api/crm/usuarios')).status, 403);
  assert.equal((await req(api, '/api/crm/auditoria')).status, 403);
  assert.equal((await req(api, '/api/crm/folha/conferir', { method: 'POST', corpo: { filiadoId: criado.j.id, competencia: '10/2026', ok: true } })).status, 200);
  await repo.logout();

  assert.equal((await req(api, '/api/auth/login', { method: 'POST', corpo: { login: 'consulta', senha: 'senha-consulta-1' } })).status, 200);
  assert.equal((await req(api, '/api/crm/filiados', { method: 'POST', corpo: payloadFiliado({ name: 'Outro', cpf: '' }) })).status, 403);
  assert.equal((await req(api, '/api/crm/filiados')).status, 200);
  assert.equal((await req(api, '/api/crm/filiados/' + criado.j.id, { method: 'PUT', corpo: payloadFiliado() })).status, 403);
  await repo.logout();
  assert.equal((await req(api, '/api/crm/filiados')).status, 401);
});

test('usuário desativado não autentica', async () => {
  const repo = await novoRepo();
  await repo.criarUsuario({ nome: 'Beto', login: 'beto', senha: 'senha-beto-1', papel: 'colaborador' });
  const u = repo.usuarioPorLogin('beto');
  await repo.editarUsuario(u.id, { ativo: false });
  repo.bloquear();
  const r = await repo.autenticar('beto', 'senha-beto-1');
  assert.equal(r.ok, false);
  assert.equal(r.inativo, true);
});

test('CRUD de filiado, validação, duplicidade, busca por CPF e bloqueio otimista', async () => {
  const repo = await novoRepo();
  const api = await apiDe(repo);
  const r1 = await req(api, '/api/crm/filiados', { method: 'POST', corpo: payloadFiliado() });
  assert.equal(r1.status, 201);
  const bad = await req(api, '/api/crm/filiados', { method: 'POST', corpo: payloadFiliado({ name: '', cpf: '111.111.111-11' }) });
  assert.equal(bad.status, 422);
  const dup = await req(api, '/api/crm/filiados', { method: 'POST', corpo: payloadFiliado({ name: 'Outra Pessoa' }) });
  assert.equal(dup.status, 422);
  const list = await req(api, '/api/crm/filiados?q=' + encodeURIComponent('52998224725'));
  assert.equal(list.j.total, 1);
  const det = await req(api, '/api/crm/filiados/' + r1.j.id);
  assert.equal(det.j.filiado.name, 'Ana Lima Souza');
  const stale = await req(api, '/api/crm/filiados/' + r1.j.id, { method: 'PUT', corpo: { ...payloadFiliado(), name: 'Ana Atualizada', atualizadoEm: '1999-01-01T00:00:00.000Z' } });
  assert.equal(stale.status, 409);
  const upd = await req(api, '/api/crm/filiados/' + r1.j.id, { method: 'PUT', corpo: { ...payloadFiliado(), name: 'Ana Atualizada', atualizadoEm: det.j.filiado.updatedAt } });
  assert.equal(upd.status, 200);
  const del = await req(api, '/api/crm/filiados/' + r1.j.id, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal(repo.filiados.size, 0);
});

test('atendimentos, agenda e conferência de folha com desfazer', async () => {
  const repo = await novoRepo();
  const api = await apiDe(repo);
  const f = await req(api, '/api/crm/filiados', { method: 'POST', corpo: payloadFiliado() });
  const at = await req(api, '/api/crm/atendimentos', { method: 'POST', corpo: { filiadoId: f.j.id, name: 'Dúvida', dateStart: '2026-11-24T09:00', modalidade: D.MODAL[0], setor: D.SETORES[0], statusAtendimento: 'Agendado' } });
  assert.equal(at.status, 201);
  assert.equal((await req(api, '/api/crm/atendimentos?q=Dúvida')).j.total, 1);
  assert.equal((await req(api, '/api/auth/session')).j.authenticated, true);
  await req(api, '/api/auth/login', { method: 'POST', corpo: { login: 'admin', senha: 'senha-admin-1' } }); // re-login fresh state
  const agenda = await req(api, '/api/crm/agenda?mes=2026-11');
  assert.equal(agenda.j.length, 1);
  const conf = await req(api, '/api/crm/folha/conferir', { method: 'POST', corpo: { filiadoId: f.j.id, competencia: '10/2026', ok: true } });
  assert.equal(conf.status, 200);
  const lista = await req(api, '/api/crm/folha/conferencia?competencia=10/2026');
  assert.equal(lista.j.items.length, 1);
  assert.ok(lista.j.items[0].marca);
  const undo = await req(api, '/api/crm/folha/desfazer', { method: 'POST', corpo: { filiadoId: f.j.id, competencia: '10/2026' } });
  assert.equal(undo.status, 200);
  assert.equal((await req(api, '/api/crm/folha/conferencia?competencia=10/2026')).j.items[0].marca, null);
});

test('importação CSV e log; dryRun não altera dados', async () => {
  const repo = await novoRepo();
  const api = await apiDe(repo);
  const csv = 'name;matricula;cpf;statusFiliacao\nMaria da Silva;12345;529.982.247-25;Ativo\n';
  const dry = await req(api, '/api/crm/importar/csv', { method: 'POST', corpo: { csv, dryRun: true, arquivo: 'teste.csv' } });
  assert.equal(dry.status, 200);
  assert.equal(dry.j.R.novos, 1);
  assert.equal(repo.filiados.size, 0);
  const real = await req(api, '/api/crm/importar/csv', { method: 'POST', corpo: { csv, arquivo: 'teste.csv' } });
  assert.equal(real.status, 200);
  assert.equal(repo.filiados.size, 1);
  const imp = await req(api, '/api/crm/importacoes');
  assert.equal(imp.j[0].origem, 'csv');
  const csvOut = await api('/api/crm/exportar/csv');
  assert.equal(csvOut.status, 200);
  assert.match(await csvOut.text(), /Maria da Silva/);
  const modelo = await api('/api/crm/modelo/csv');
  assert.match(await modelo.text(), /name;matricula/);
});

test('auditoria encadeada verifica integridade e detecta adulteração direta no IndexedDB', async () => {
  const repo = await novoRepo();
  const api = await apiDe(repo);
  await req(api, '/api/crm/filiados', { method: 'POST', corpo: payloadFiliado() });
  const v = await req(api, '/api/crm/auditoria/integridade');
  assert.equal(v.status, 200);
  assert.equal(v.j.ok, true);
  assert.ok(v.j.total >= 2);
  const lista = await req(api, '/api/crm/auditoria');
  assert.equal(lista.status, 200);
  assert.ok(lista.j.items.some((x) => x.acao === 'criar_filiado'));
  // tamper with a line directly in the store
  const log = await repo.db.get('auditoria', 'log');
  log[0].acao = 'adulterado';
  await repo.db.put('auditoria', 'log', log);
  repo.auditoria = log;
  const v2 = await repo.verificarAuditoria();
  assert.equal(v2.ok, false);
  assert.equal(v2.quebradoEm, 1);
});

test('snapshots locais: criado antes de mutação em lote, listado, restaurado e podado', async () => {
  const repo = await novoRepo();
  const api = await apiDe(repo);
  await req(api, '/api/crm/importar/csv', { method: 'POST', corpo: { csv: 'name;matricula\nAna;10\n', arquivo: 'a.csv' } });
  await req(api, '/api/crm/importar/csv', { method: 'POST', corpo: { csv: 'name;matricula\nBeto;20\n', arquivo: 'b.csv' } });
  assert.equal(repo.filiados.size, 2);
  const backups = await req(api, '/api/crm/backups');
  assert.ok(backups.j.length >= 2);
  assert.ok(backups.j.every((b) => b.arquivo.endsWith('.enc.json')));
  const rawSnap = await repo.db.get('snapshots', backups.j[0].arquivo);
  assert.ok(!JSON.stringify(rawSnap).includes('Beto'), 'snapshot deve ser cifrado');
  const ultima = backups.j[0].arquivo; // snapshot mais recente = antes da importação b.csv (só Ana)
  const rest = await req(api, '/api/crm/backups/restaurar', { method: 'POST', corpo: { arquivo: ultima } });
  assert.equal(rest.status, 200);
  assert.equal(repo.filiados.size, 1);
  assert.equal([...repo.filiados.values()][0].name, 'Ana');
});

test('backup cifrado em arquivo restaura em outra máquina e mantém usuários/senhas', async () => {
  const repo = await novoRepo();
  const api = await apiDe(repo);
  await req(api, '/api/crm/usuarios', { method: 'POST', corpo: { nome: 'Colab', login: 'colab', senha: 'senha-colab-1', papel: 'colaborador' } });
  await req(api, '/api/crm/filiados', { method: 'POST', corpo: payloadFiliado() });
  const exp = await req(api, '/api/crm/backups/exportar', { method: 'POST' });
  assert.equal(exp.status, 200);
  assert.match(exp.j.nome, /^sindicrm-backup-.*\.json$/);
  const envelope = exp.j.dados;
  assert.equal(envelope.app, 'SindiCRM');
  assert.equal(envelope.formato, 'sindicrm-pwa-backup');
  assert.ok(!JSON.stringify(envelope).includes(CPF1), 'arquivo de backup não pode conter CPF em claro');
  assert.equal(envelope.usuarios.length, 2);

  const db2 = createMemoryDb();
  const repo2 = new LocalRepo({ db: db2, iteracoes: ITER });
  await repo2.init();
  await assert.rejects(() => repo2.importarBackupArquivo(envelope, { login: 'admin', senha: 'errada' }), /inválidos/);
  const r = await repo2.importarBackupArquivo(envelope, { login: 'admin', senha: 'senha-admin-1' });
  assert.equal(r.ok, true);
  assert.equal(repo2.filiados.size, 1);
  assert.equal([...repo2.filiados.values()][0].cpf, CPF1);
  assert.equal(repo2.usuarios.size, 2);
  const api2 = await apiDe(repo2);
  assert.equal((await req(api2, '/api/auth/session')).j.authenticated, true);
  assert.equal((await req(api2, '/api/auth/logout', { method: 'POST' })).status, 200);
  assert.equal((await req(api2, '/api/auth/login', { method: 'POST', corpo: { login: 'colab', senha: 'senha-colab-1' } })).status, 200);
  assert.equal((await req(api2, '/api/crm/auditoria/integridade')).status, 403);
  assert.equal((await repo2.verificarAuditoria()).ok, true);
});

test('backup via rota pública de restauração e validação de formato', async () => {
  const repo = await novoRepo();
  const api = await apiDe(repo);
  const exp = await req(api, '/api/crm/backups/exportar', { method: 'POST' });
  const repo2 = new LocalRepo({ db: createMemoryDb(), iteracoes: ITER });
  await repo2.init();
  const api2 = await apiDe(repo2);
  const bad = await req(api2, '/api/auth/restaurar', { method: 'POST', corpo: { backup: { app: 'x' }, login: 'admin', senha: 'senha-admin-1' } });
  assert.equal(bad.status, 422);
  const bom = await req(api2, '/api/auth/restaurar', { method: 'POST', corpo: { backup: exp.j.dados, login: 'admin', senha: 'senha-admin-1' } });
  assert.equal(bom.status, 200);
  assert.equal(bom.j.nome, 'Secretária');
  assert.equal((await req(api2, '/api/crm/bootstrap')).status, 200);
});

test('outra aba perde a sessão quando o admin desativa ou redefine a senha do usuário', async () => {
  const db = createMemoryDb();
  const repoA = new LocalRepo({ db, iteracoes: ITER });
  await repoA.init();
  await repoA.setupInicial({ nome: 'Admin', login: 'admin', senha: 'senha-admin-1' });
  await repoA.criarUsuario({ nome: 'Colab', login: 'colab', senha: 'senha-colab-1', papel: 'colaborador' });
  const repoB = new LocalRepo({ db, iteracoes: ITER });
  await repoB.init();
  assert.equal((await repoB.autenticar('colab', 'senha-colab-1')).ok, true);
  const apiA = await apiDe(repoA);
  const apiB = await apiDe(repoB);
  assert.equal((await req(apiB, '/api/auth/session')).j.authenticated, true);
  const colab = repoA.usuarioPorLogin('colab');
  await req(apiA, '/api/crm/usuarios/' + colab.id + '/senha', { method: 'PUT', corpo: { senha: 'senha-nova-2' } });
  assert.equal((await req(apiB, '/api/auth/session')).j.authenticated, false);
  assert.equal((await req(apiB, '/api/crm/filiados')).status, 401);
  assert.equal(repoB.usuario, null);
});
