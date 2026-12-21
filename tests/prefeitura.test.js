import test from 'node:test';
import assert from 'node:assert/strict';
import { proxyPrefeitura, validarCaminhoUpstream, UPSTREAM } from '../functions/_lib/prefeitura-proxy.js';
import Prefeitura from '../public/js/prefeitura.js';
import { createMemoryDb } from '../public/js/idb.js';
import { LocalRepo } from '../public/js/store.js';
import { createLocalApi } from '../public/js/local-api.js';

const req = (url, opts = {}) => new Request('https://sindicato.example' + url, { method: opts.method || 'GET' });

test('proxy: repassa GET whitelisted com query e stream, sem método ou rota fora da lista', async () => {
  let chamada = null;
  const fetchFake = async (url, opts) => {
    chamada = { url, opts };
    return new Response(JSON.stringify([{ ok: 1 }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const r = await proxyPrefeitura(req('/api/prefeitura/pessoal/servidor?exercicio=2026&mes=10'), ['pessoal', 'servidor'], { fetchImpl: fetchFake });
  assert.equal(r.status, 200);
  assert.equal(chamada.url, UPSTREAM + '/api/pessoal/servidor?exercicio=2026&mes=10');
  assert.equal(chamada.opts.method, 'GET');
  assert.deepEqual(await r.json(), [{ ok: 1 }]);
  assert.equal(r.headers.get('Cache-Control'), 'no-store');

  const post = await proxyPrefeitura(req('/api/prefeitura/pessoal', { method: 'POST' }), ['pessoal'], { fetchImpl: fetchFake });
  assert.equal(post.status, 405);

  const banned = await proxyPrefeitura(req('/api/prefeitura/usuarios'), ['usuarios'], { fetchImpl: fetchFake });
  assert.equal(banned.status, 400);

  const trav = await proxyPrefeitura(req('/api/prefeitura/pessoal/../secretarias'), ['pessoal', '..', 'secretarias'], { fetchImpl: fetchFake });
  assert.equal(trav.status, 400);

  const ex = await proxyPrefeitura(req('/api/prefeitura/pessoal?exercicio=abcd'), ['pessoal'], { fetchImpl: fetchFake });
  assert.equal(ex.status, 400);
  const mes = await proxyPrefeitura(req('/api/prefeitura/pessoal?mes=13'), ['pessoal'], { fetchImpl: fetchFake });
  assert.equal(mes.status, 400);

  assert.equal(validarCaminhoUpstream('/api/trFerias/resumido?servidorId=1').ok, true);
  assert.equal(validarCaminhoUpstream('/api/outro').ok, false);
  const reqHttp = new Request('https://x/api/prefeitura/pessoal?exercicio=2026', { headers: { Accept: 'application/json' } });
  assert.equal(reqHttp.method, 'GET');
});

test('proxy: erros de rede/timeout viram 502/504 JSON', async () => {
  const r1 = await proxyPrefeitura(req('/api/prefeitura/pessoal'), ['pessoal'], { fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(r1.status, 502);
  assert.match((await r1.json()).erro, /offline/);
  const r2 = await proxyPrefeitura(req('/api/prefeitura/pessoal'), ['pessoal'], { fetchImpl: async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; } });
  assert.equal(r2.status, 504);
});

test('cliente Prefeitura: monta URL pelo proxy, progresso ao vivo e modo offline tolerante', async () => {
  const vistas = [];
  const fetchFake = async (url) => {
    vistas.push(url);
    const p = new URL(url, 'https://local.invalid');
    const path = p.pathname.replace('/api/prefeitura/', '/api/');
    if (path === '/api/pessoal/servidor') return Response.json([{ Matricula: '100', cd_Servidor: '5', cd_LotacaoServidor: '9', LotacaoServidorNome: 'SEMED' }]);
    if (path === '/api/pessoal') return Response.json([{ Matricula: '100', ServidorNome: 'MARIA DA SILVA', Mes: '10', Ano: '2026', CargoNome: 'PROFESSOR', QuadroNome: 'Estatutário', LotacaoNome: 'SEMED' }, { Matricula: '100', ServidorNome: 'MARIA DA SILVA', Mes: '9', Ano: '2026' }]);
    if (path === '/api/trFerias') return Response.json([]);
    if (path === '/api/trCessao/1') return Response.json([]);
    if (path === '/api/pessoal/cargo') return Response.json([{ cd_CargoServidor: '1', CargoNome: 'PROFESSOR' }]);
    if (path === '/api/secretariasEmUso') return Response.json([{ Id: '1', Nome: 'SEMED' }]);
    if (path === '/api/pessoal/anos') return Response.json([{ Valor: '2026' }]);
    if (path === '/api/trFerias/resumido') return Response.json([{ inicio: '2026-10-01', fim: '2026-10-20' }]);
    if (path === '/api/trLicencaMedica/Servidor/5') return Response.json([]);
    if (path === '/api/trLicencaMedica') return Response.json([]);
    return new Response('not found', { status: 404 });
  };
  const pref = new Prefeitura({ fetchImpl: fetchFake });
  const etapas = [];
  const bundle = await pref.buscarBundle({ exercicio: '2026', mes: '10', aoAndar: (etapa, id, msg) => etapas.push([etapa, id, msg]) });
  assert.equal(bundle.competencia, '10/2026');
  assert.equal(bundle.linhasPessoais.length, 1);
  assert.equal(bundle.linhasPessoais[0].cd_Servidor, '5');
  assert.ok(vistas.every((u) => u.startsWith('/api/prefeitura/')));
  assert.ok(etapas.some(([e, id]) => e === 'feito' && id === 'servidores'));
  assert.equal((await pref.buscarOcorrenciasServidor('5')).ferias.length, 1);
  assert.equal((await pref.buscarOcorrenciasServidor('abc')).erros[0], 'ServidorId inválido');
});

test('sync da Prefeitura via API local em modo progresso NDJSON e dryRun', async () => {
  const repo = new LocalRepo({ db: createMemoryDb(), iteracoes: 1000 });
  await repo.init();
  await repo.setupInicial({ nome: 'Admin', login: 'admin', senha: 'senha-admin-1' });
  const fake = {
    async buscarBundle() {
      return {
        exercicio: '2026', mes: 10, competencia: '10/2026',
        linhasPessoais: [{ ServidorNome: 'MARIA DA SILVA', Matricula: '100', ServidorCpf: '***.*29.978-**', QuadroNome: 'Estatutário', LotacaoNome: 'SEMED', CargoNome: 'PROFESSOR', Mes: '10', Ano: '2026' }],
        servidores: [], cargos: [], lotacoes: [], secretarias: [], anos: [], ferias: [], licencas: [], cessoes: [], erros: []
      };
    }
  };
  const api = createLocalApi({ repo, prefeitura: fake });
  const post = (corpo) => api('/api/crm/importar/prefeitura', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  const dry = await post({ exercicio: '2026', mes: '10', dryRun: true, progresso: true });
  assert.equal(dry.status, 200);
  const reader = dry.body.getReader();
  const dec = new TextDecoder();
  let texto = '';
  for (;;) { const { done, value } = await reader.read(); if (done) break; texto += dec.decode(value, { stream: true }); }
  const eventos = texto.trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(eventos.some((e) => e.etapa === 'cruzando'));
  const pronto = eventos.find((e) => e.etapa === 'pronto');
  assert.equal(pronto.resultado.R.novos, 1);
  assert.equal(repo.filiados.size, 0);

  const real = await post({ exercicio: '2026', mes: '10', progresso: true });
  assert.equal(real.status, 200);
  const txt2 = await real.text();
  assert.match(txt2, /"etapa":"pronto"/);
  assert.equal(repo.filiados.size, 1);
  assert.equal([...repo.filiados.values()][0].statusFiliacao, 'Não filiado');
  assert.equal(repo.metaGet('ultima_sync_competencia'), '10/2026');
  assert.ok(repo.catalogo['cargo|1'] === undefined);
});
