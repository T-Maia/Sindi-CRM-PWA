# Deploy direto com Wrangler (funciona já)
Rode da raiz do projeto (não entre em public), porque o Wrangler procura functions/ no diretório atual e precisa enviá-lo junto:

```
cd /home/maia/Projetos/SINTRAG/Sindi-CRM-PWA
npx wrangler login
npx wrangler pages project create sindi-crm-pwa --production-branch main
npx wrangler pages deploy public --project-name sindi-crm-pwa
```




# SindiCRM PWA

Gestão de filiados para sindicatos de servidores públicos — **local-first**: o programa é hospedado de graça no Cloudflare Pages, mas **os dados ficam somente no computador da secretaria**, no IndexedDB do navegador, cifrados e com backup em arquivo.

> Este é um projeto novo, separado do `SindiCRM` V16 (servidor Node + SQLite). O repositório antigo permanece intocado como referência histórica; este não depende dele em runtime.

## Funcionalidades

| Tela | O que faz |
|---|---|
| **Primeiro acesso** | Cria o usuário administrador local naquele navegador/computador (senha obrigatória) e gera a chave de dados (DEK) |
| **Painel** | Taxa de filiação (anel), composição da base, processo Nova filiação → Ativo → Pendente, pontos de atenção, últimos atendimentos, busca global |
| **Servidores** | Lista com busca (nome, matrícula, CPF sem pontuação, cargo, secretaria), filtros (filiados, fora da base, sem autorização), ficha completa com dependentes, validação canônica, linha do tempo e ocorrências |
| **Conferência de folha** | Por competência: descontou / não descontou com motivo, desfazer, indicadores de lote |
| **Atendimentos e Agenda** | Registro na hora ou agendamento (presencial/WhatsApp), calendário mensal, relato e vínculo com o servidor |
| **Base da Prefeitura** | Sincronização pela API da transparência com etapas ao vivo e preview antes de aplicar (só acrescenta/completa), ocorrências de férias/licenças/cessões; fallback de importação `.xlsx`/`.csv` |
| **Backup e dados** | Exportação de **backup cifrado em arquivo `.json`**, importação/restauração com login+senha do backup, snapshots automáticos cifrados no IndexedDB (10 mais recentes), CSV de filiados/modelo e importação CSV |
| **Usuários** (admin) | Usuários locais com papéis **admin**, **colaborador** e **consulta**; criar, editar, desativar, redefinir senha; guarda do último admin ativo |
| **Auditoria** (admin) | Log local filtrável (usuário, ação, período), verificação da cadeia HMAC e exportação CSV |
| **Configurações** | 16 temas + editor de temas personalizados com checagem WCAG ≥ 4,5:1, troca de senha, custódia/armazenamento, bloquear e sair |

## Segurança e custódia dos dados

- **Sem servidor de dados**: o Cloudflare entrega apenas arquivos estáticos (`public/`) e a Pages Function faz proxy GET de rotas públicas da API da Prefeitura (`/api/prefeitura/*`). Nenhum filiado, PII ou backup sai do computador.
- **Criptografia em repouso**: campos sensíveis (CPF, RG, e-mail, telefone, endereço, CPF/RG de dependentes) são cifrados por campo com **AES-256-GCM** no IndexedDB. A DEK aleatória é embrulhada (AES-GCM) com uma chave derivada da senha de cada usuário via **PBKDF2-SHA256 (600.000 iterações)**. Subchaves vêm de HKDF.
- **Senha local por usuário**: a primeira secretária/admin é criada no primeiro acesso daquela máquina; ela pode criar colaboradores/admins. Trocar ou redefinir senha só re-embrulha a DEK. Bloquear/sair apaga a DEK da memória.
- **Esquecer a senha do único admin ativo = perder os dados**: não há recuperação no servidor. Um admin logado pode redefinir a senha dos outros usuários. Guarde as senhas e os backups.
- **Papéis são barreira de operação**: como tudo roda no computador do usuário, quem tem acesso total ao navegador/SO poderia inspecionar o código; as permissões organizam o trabalho e a criptografia protege repouso/backups. A auditoria local encadeada (HMAC) registra quem fez o quê, sem valores sensíveis.
- **Persistência do navegador**: use sempre o mesmo navegador e o mesmo endereço (`sindicato.maiacloud.dev`). Limpar dados do navegador, trocar de perfil ou mudar de domínio apaga o banco se não houver backup. O app pede `navigator.storage.persist()` e recomenda instalar como PWA e exportar backups cifrados periodicamente.

### Matriz de permissões

| Ação | admin | colaborador | consulta |
|---|:---:|:---:|:---:|
| Ver painel, servidores, agenda, atendimentos, conferência | ✅ | ✅ | ✅ |
| Criar/editar servidor, atendimento, conferir/desfazer folha | ✅ | ✅ | ❌ |
| Excluir servidor, importar CSV/arquivo/API | ✅ | ❌ | ❌ |
| Backups (exportar/restaurar/snapshots), usuários, auditoria | ✅ | ❌ | ❌ |

## Arquitetura

```
Navegador (dados só aqui)                         Cloudflare Pages (grátis)
┌──────────────────────────────────────┐          ┌─────────────────────────────┐
│ public/js/app.js      UI (sem innerHTML)        │ public/ estáticos + PWA     │
│ public/js/local-api.js  rotas /api/* locais     │ sw.js cacheia app shell     │
│ public/js/store.js    IndexedDB + WebCrypto      │                             │
│ public/js/domain.js   regras puras (spec)        │ functions/_lib/proxy GET    │
│ public/js/crypto.js   PBKDF2/HKDF/AES-GCM/HMAC  │ /api/prefeitura/* ──────────┼─► API pública
│ public/js/prefeitura.js + xlsx.js               └─────────────────────────────┘   Prefeitura
└──────────────────────────────────────┘
```

- Zero dependências externas; sem build/bundler: `public/` é publicado como está e `functions/` é detectado pelo Pages.
- `local-api.js` preserva o formato de rotas REST que a UI herdou do V16, mas executa tudo no navegador (sem rede/sessão/CSRF; login local desbloqueia a DEK).
- `scripts/serve.mjs` serve `public/` e espelha o proxy localmente para desenvolvimento.

## Rodar localmente

Requisitos: Node.js **22.5+** (para testes/dev) e um navegador moderno (recomendado Chrome/Edge desktop).

```sh
npm run dev     # http://127.0.0.1:8788
npm test        # 73 testes (domínio, crypto, store, proxy, xlsx, UI/PWA)
npm run test:coverage
```

No primeiro acesso localmente, aparece a tela de **Primeiro acesso** criando o admin. Para simular a Pages Function localmente, o `serve.mjs` já expõe `/api/prefeitura/*`; a sincronização real da Prefeitura usa a internet.

## Deploy no Cloudflare Pages (free tier)

1. No painel Cloudflare → **Workers & Pages → Create → Pages → Connect to Git**, selecione o repositório GitHub e a branch `main`.
2. Configuração de build:
   - **Build command**: deixe vazio (ou `true`)
   - **Build output directory**: `public`
   - O diretório `functions/` na raiz é detectado automaticamente (proxy `/api/prefeitura/*`).
3. Domínio: adicione `sindicato.maiacloud.dev` como custom domain no projeto Pages. Como `maiacloud.dev` está na mesma conta Cloudflare, o CNAME e o certificado HTTPS são criados automaticamente.
4. Não há variáveis de ambiente nem segredos no Pages. O limite gratuito do Workers Free (100.000 requisições/dia, 10 ms CPU) cobre com folga o proxy; arquivos estáticos são ilimitados.
5. Atualizações: push em `main` → deploy automático no Pages. O GitHub Actions (`.github/workflows/ci.yml`) roda `node --check` + `npm test` antes; recomenda-se proteger a branch `main` para exigir o check.

### Primeiro acesso na secretaria

1. Abrir `https://sindicato.maiacloud.dev` no computador da secretaria (Chrome/Edge).
2. Criar a senha da administração (primeira secretária) — mínimo 8 caracteres.
3. Configurações → “Fixar dados neste navegador” (e opcionalmente instalar a PWA pelo ícone de instalação do navegador).
4. Usuários → “Novo usuário” para criar colaboradores/admin.
5. Backup e dados → “Baixar backup cifrado (.json)”: guardar o arquivo fora do computador (pen drive/nuvem do sindicato). O backup só restaura com um login e senha que existiam nele.

## Backup, restauração e recuperação

- **Rotina recomendada**: exportar backup cifrado semanalmente (e antes de atualizações grandes) para uma pasta protegida/pendrive. O painel mostra `dias sem backup`.
- **Snapshots locais**: antes de importações/sincronizações/restaurações o sistema grava um snapshot cifrado no IndexedDB (10 mais recentes) — protege contra engano recente, não contra perda do computador/navegador.
- **Restaurar em outro computador**: abrir o app, escolher “Restaurar backup de outro computador”, selecionar o `.json`, informar login e senha de um usuário existente no backup. Usuários, papéis, dados e auditoria voltam; a sessão passa a ser daquele usuário.
- **Restaurar snapshot**: Backup e dados → Restaurar (cria automaticamente um snapshot do estado atual antes de substituir).
- **Domínio fixo**: a custódia é por origem. Se um dia trocar de domínio, exporte um backup antes; os dados não migram juntos.

Detalhes operacionais em [`docs/runbook.md`](docs/runbook.md).

## Testes

- `tests/domain.test.js`: 42 testes de contrato (comportamento herdado do V13c/V16).
- `tests/crypto.test.js`: embrulho/desembrulho de DEK, senha errada, AES-GCM por campo, blind index, payload e HMAC.
- `tests/store.test.js`: setup/login, perfis e matriz de permissões, último admin, sessão invalidada entre abas, CRUD, conferência, importação CSV, auditoria/adulteração, snapshots, backup/restore cifrado em “outra máquina” e via rota pública.
- `tests/prefeitura.test.js`: proxy whitelisted (método, path traversal, parâmetros, timeout/erro), cliente browser e sync NDJSON dry-run/real.
- `tests/xlsx.test.js`: leitura XLSX no navegador (zip/XML/datas/consolidação).
- `tests/ui.test.js`: segurança estática (sem innerHTML/eval/CDN/handlers inline), PWA (manifest/ícones/precache do service worker), CSP `_headers`, temas WCAG e fluxos de login/setup no cliente.

## Estrutura

```
public/                 assets estáticos + PWA (saída do Pages)
  index.html, styles.css, temas.js, manifest.webmanifest, sw.js, _headers, icons/
  js/                   domain, crypto, idb, store, local-api, prefeitura, xlsx, app
functions/              Pages Functions (proxy Prefeitura whitelisted)
scripts/                serve.mjs (dev) e gen-icons.mjs (ícones PNG)
tests/                  suíte completa sem dependências externas
docs/runbook.md         operação, deploy, backup/restore e troubleshooting
.github/workflows/ci.yml  portões (syntax + testes + cobertura)
```

Para contribuidores: leia [`AGENTS.md`](AGENTS.md) antes de alterar — lá estão as regras de camadas, criptografia, armadilhas conhecidas e o Definition of Done.
