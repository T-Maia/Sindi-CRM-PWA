# AGENTS.md — SindiCRM PWA

> Guia para agentes e desenvolvedores. Projeto local-first separado do repositório
> `SindiCRM` (V16 servidor Node/SQLite), que permanece intocado como referência
> histórica. Este projeto não depende do repositório antigo em runtime.

## Snapshot

- **O que é**: PWA de gestão para sindicatos (servidores, atendimentos, agenda,
  conferência de folha, base da Prefeitura, backups cifrados, auditoria, temas).
  **Dados ficam apenas no computador do usuário** (IndexedDB do navegador).
- **Stack**: HTML/CSS/ES Modules no navegador + Pages Function apenas como proxy
  público da Prefeitura. **Zero dependências externas**; Node ≥ 22.5 (validado 26)
  só para testes/dev. Sem etapa de build.
- **Idioma**: código, comentários, testes e commits em inglês; UI/README/docs em
  português (decisão do produto).
- **Deploy**: Cloudflare Pages (grátis) conectado ao GitHub — build command vazio,
  output `public/`; `/functions` é detectado automaticamente. Nenhum segredo/env
  necessário.

## Comandos e portões

```
npm run dev            # servidor local http://127.0.0.1:8788 (public + proxy)
npm test               # node --test tests/  (gate: 100% verde)
npm run test:coverage  # gate: ≥ 85% de linhas em domain.js e store.js
node --check public/js/*.js public/sw.js functions/_lib/prefeitura-proxy.js \
  'functions/api/prefeitura/[[path]].js' scripts/*.mjs
```

Commit só após: testes 100% verdes, `node --check` limpo, cobertura mantida e
auto-revisão honesta. Um commit = uma fase atômica. Mensagem em inglês.

## Arquitetura — regras duras

```
domain.js (puro)  ←  store.js (IndexedDB + WebCrypto)  ←  local-api.js (rotas)
      ↑                    ↑                                   ↑
  testes          idb.js / crypto.js / prefeitura.js / xlsx.js    app.js (UI)
                                                                   │
functions/_lib/prefeitura-proxy.js (Pages Function / dev server) ─┘ (só API pública)
```

1. `public/js/domain.js` é puro (sem I/O/crypto/HTTP) e é o **spec de
   comportamento** (42 testes de contrato portados do V16/V13c). Nunca edite
   teste para o build passar.
2. `store.js` é o único lugar que fala com IndexedDB e com as chaves. PII vai
   sempre cifrada (AES-GCM por campo) no banco; o mapa é `ENC_FIELDS` em
   `store.js`. Campo sensível novo = incluir no mapa + teste de que o valor não
   aparece em claro no IndexedDB/backup.
3. **Modelo de chaves**: uma DEK aleatória (32 bytes) protege os dados; cada
   usuário local tem `chave` = DEK embrulhada (AES-GCM) por uma chave derivada da
   senha (PBKDF2-SHA256, 600k iterações em produção; testes usam `iteracoes`
   baixo). Trocar/resetar senha só re-embrulha a DEK — nunca recifra a base.
   Subchaves (campo, blind index, auditoria) vêm de HKDF.
4. `local-api.js` mantém o contrato de rotas que o cliente já usava (`/api/...`)
   e é o **único ponto de autorização**: checa papel em cada rota (admin,
   colaborador, leitura), valida sessão contra o IndexedDB a cada requisição e
   registra auditoria. A UI `pode()` é só UX.
5. `app.js` é apresentação pura: sem `innerHTML`/`insertAdjacentHTML`/handlers
   inline, tudo via `el()`/`svgEl()`, sem CDN; scripts em module escopado.
6. `functions/_lib/prefeitura-proxy.js` só faz GET público whitelisted
   (`/api/pessoal*`, `/api/trFerias*`, `/api/trLicencaMedica*`, `/api/secretarias*`,
   `/api/trCessao/*`), valida `exercicio`/`mes`, nunca guarda dados de usuário e
   nunca é cacheado pelo service worker.
7. Backup cifrado `.json` (`formato: sindicrm-pwa-backup`) contém os usuários e
   seus embrulhos de DEK + payload cifrado pela DEK; a restauração exige login e
   senha de um usuário do backup. Formato versionado: mudança breaking = nova
   versão + importação compatível + teste.

## Armadilhas conhecidas

1. **Origem é parte do banco**: IndexedDB é por origem. Trocar domínio, limpar
   dados do navegador ou trocar de perfil apaga os dados sem backup. Documentar
   sempre; o app não pode migrar sozinho.
2. **Persistência do navegador não é garantida**: `navigator.storage.persist()`
   ajuda, mas o usuário precisa exportar backups em arquivo. Nunca prometer
   recuperação de senha: perder a senha do único admin ativo = dados perdidos.
3. **Duas abas**: cada aba tem sua cópia em memória do repo. `local-api.js`
   revalida o usuário no IndexedDB em toda requisição (`validarSessaoAtual`) e
   dispara `BroadcastChannel('sindicrm')` em mutações com `source: TAB_ID`; a UI
   ignora mensagens da própria aba (`aceitaBroadcast`) e recarrega boot/sessão
   com debounce, sem sobrescrever diálogo aberto. O stream de progresso da
   Prefeitura NÃO dispara broadcast no início: só depois de aplicar de fato
   (`notificarOutrasAbas`), senão a própria tela se re-renderiza e apaga o
   progresso (bug real já corrigido).
4. **Teste de service worker**: `tests/ui.test.js` exige que todo `.js` de
   `public/js`, CSS, temas, manifest e ícones estejam na lista `ASSETS` do
   `sw.js`. Ao adicionar asset, atualize `ASSETS` e `CACHE_VERSION`.
5. **Crypto é assíncrono**: nenhum método do store/domain de persistência pode
   fingir ser síncrono. `local-api` e handlers são async; erros de GCM devem
   falhar explicitamente (não há catch silencioso em fluxo de negócio).
6. **Node sem IndexedDB**: testes de store usam `createMemoryDb()` de `idb.js`
   (mesma interface assíncrona). Não introduzir dependência `fake-indexeddb`.
7. **PBKDF2 é caro de propósito**: nunca reduzir as iterações de produção para
   acelerar teste; injete `iteracoes` baixo no `new LocalRepo({ db, iteracoes })`.
8. **XLSX no navegador** depende de `DecompressionStream('deflate-raw')`; em
   navegador sem suporte retorna erro claro (Chrome/Edge atualizados são o alvo).
9. **CSV export no app**: não usar `<a href="/api/...">` (no Pages isso vira
   navegação 404); usar `baixarRota()` com o transporte local.
10. **Proxy no dev**: `scripts/serve.mjs` usa a mesma função de
    `functions/_lib/prefeitura-proxy.js`; não duplicar whitelist em outro lugar.
    O portal da Prefeitura é lento (o endpoint de servidores já levou ~29 s e a
    folha tem ~17 MB): mantenha timeouts do cliente (150 s) acima do proxy
    (120 s); não voltar para 30 s. O preview do dryRun fica em memória por
    10 min (`previewCache` no `local-api.js`) para "Aplicar" não baixar tudo de
    novo; limpar em logout/restore e nunca cachear em edge.
11. **PII em testes/backups**: nunca logar valores sensíveis na auditoria (só
    nomes de campos); backups devem ser testados para não conter CPF em claro.

## Estrutura

```
public/            saída estática do Pages (index.html, _headers, sw.js, manifest, icons)
  js/domain.js     regras puras (port do V16)
  js/crypto.js     WebCrypto: PBKDF2, HKDF, AES-GCM, HMAC
  js/idb.js        wrapper IndexedDB + createMemoryDb para testes
  js/store.js      repositório local, Papéis, auditoria, snapshots, backup
  js/local-api.js  dispatcher /api/* local + autorização + validação de sessão
  js/prefeitura.js cliente browser da API da Prefeitura via proxy
  js/xlsx.js       leitor XLSX nativo (DecompressionStream)
  js/app.js        UI e telas (módulo ES; temas.js clássico carregado antes dele)
  (temas.js fica na raiz de public/, como script clássico antes do módulo)
functions/         Pages Functions (proxy Prefeitura)
scripts/serve.mjs  servidor dev sem dependências
scripts/gen-icons.mjs gerador dos PNGs do manifest
tests/             domain, crypto, store, prefeitura/proxy, xlsx, ui/PWA
docs/runbook.md    operação/deploy/backup
```

## Definition of Done (adaptado)

- Teste primeiro; nada de editar teste para passar.
- `npm test` verde e `node --check` limpo em todos os arquivos tocados.
- Cobertura ≥ 85% em `domain.js` e `store.js` (`npm run test:coverage`).
- Sem dependências externas, sem CDN, sem `innerHTML`, sem segredo no repo.
- Backup/formatos compatíveis e dados sensíveis cifrados no banco/backup.
- Commit atômico com mensagem em inglês que explique o porquê e traga portões.
- **Não modificar** `/home/maia/Projetos/SINTRAG/SindiCRM` (referência somente leitura).
