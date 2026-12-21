# Runbook — SindiCRM PWA (Cloudflare Pages)

> Operação para o piloto local-first: dados apenas no computador da secretaria, app estático no free tier do Cloudflare Pages e proxy público da Prefeitura.

## 1. Visão de custódia

- **Banco**: IndexedDB do navegador (origem `https://sindicato.maiacloud.dev`), criptografado por campo. Não existe servidor de banco/backup.
- **Chaves**: DEK aleatória por instalação, embrulhada com a senha de cada usuário local (PBKDF2-SHA256 600k). Não há escrow: perder a senha do único admin ativo = perder os dados.
- **Backup primário**: arquivo `.json` cifrado exportado manualmente para pen drive/nuvem do sindicato. **Snapshots locais** são conveniência contra engano recente, não backup externo.
- **Cloudflare**: só entrega `public/` e faz GET whitelisted em `/api/prefeitura/*`. Nenhum dado de filiado trafega/é armazenado no Cloudflare.

## 2. Pré-requisitos de deploy

- Conta Cloudflare (free) com o domínio `maiacloud.dev` já gerenciado no DNS.
- Repositório `Sindi-CRM-PWA` no GitHub conectado ao Cloudflare Pages.
- Nenhum segredo/variável de ambiente é necessário.

## 3. Publicar no Cloudflare Pages

1. Dashboard Cloudflare → **Workers & Pages → Create → Pages → Connect to Git**.
2. Selecionar o repositório e a branch `main`.
3. Build command: vazio (ou `true`). Build output directory: `public`.
   - `functions/api/prefeitura/[[path]].js` e `functions/_lib/prefeitura-proxy.js` são detectados automaticamente pelo Pages; não precisa de configuração adicional.
4. Criar o projeto. Após o primeiro deploy, em **Custom domains**: adicionar `sindicato.maiacloud.dev` (o CNAME/HTTPS são automáticos na mesma conta Cloudflare).
5. Verificar:
   - `https://sindicato.maiacloud.dev/api/health` não existe no Pages (é rota local do app); use a própria página e abra o DevTools/Application → Manifest/Service Worker.
   - `https://sindicato.maiacloud.dev/api/prefeitura/secretariasEmUso` deve responder JSON da Prefeitura (proxy).
   - Push em `main` gera novo deploy automático; o CI do GitHub roda `node --check` + `npm test` (+ cobertura) em paralelo aos portões do projeto.

## 4. Primeiro acesso na secretaria

1. Abrir `https://sindicato.maiacloud.dev` em Chrome/Edge desktop no computador da secretaria.
2. Preencher “Primeiro acesso”: nome da administradora, login `admin`, senha forte (≥ 8) e repetir.
3. Em Configurações → “Fixar dados neste navegador” e (opcional) instalar a PWA pelo ícone da barra de endereços.
4. Em Backup e dados → “Baixar backup cifrado (.json)” e guardar o arquivo em local seguro fora do computador.
5. Em Usuários → criar colaboradores/consulta com senha inicial; cada pessoa usa o próprio login (auditoria por usuário).
6. Em Base da Prefeitura → informar competência (MM/AAAA) → “Verificar novidades” → “Aplicar sincronização” quando a API estiver acessível.

> O primeiro acesso é por navegador/computador: uma nova máquina começa vazia e deve usar “Restaurar backup de outro computador” com um arquivo e login+senha existentes no backup.

## 5. Rotina de backup e restauração

### Exportar

Backup e dados → “Baixar backup cifrado (.json)”. O arquivo contém dados, usuários (DEK embrulhada por senha), auditoria e catálogo, cifrado com AES-GCM. Guardar em pendrive/nuvem do sindicato; o painel alerta dias sem backup.

### Restaurar em outro computador

Login → “Restaurar backup de outro computador” → escolher `.json` → informar login e senha que existiam no backup. Para rotina normal em máquina já em uso: Backup e dados → “Importar backup cifrado” (substitui dados/usuários/auditoria; a sessão passa a ser a do usuário informado).

### Restaurar snapshot local (mesmo navegador)

Backup e dados → lista de snapshots → “Restaurar”. Um snapshot do estado atual é criado antes (`antes_restauracao`). Retenção: 10 mais recentes no IndexedDB.

### Esquecimento de senha

- Admin logado pode redefinir senha de qualquer outro usuário (Usuários → “Redefinir senha”).
- Senha do único admin ativo esquecida: não há recuperação; só resta restaurar um backup anterior se houver um e lembrando uma senha de usuário daquele backup.

## 6. Operação diária e cuidados

- Usar **sempre** o mesmo navegador e o mesmo domínio (`sindicato.maiacloud.dev`). Limpar “dados de sites”, trocar de perfil ou mudar de domínio apaga o banco local se não houver backup.
- Não usar aba anônima para trabalho real (armazenamento temporário).
- Evitar instalar outro app/aba no mesmo domínio; IndexedDB é por origem.
- Sincronização da Prefeitura exige internet; o resto do CRM funciona offline após o primeiro carregamento (service worker).
- O service worker guarda somente o app shell em cache; respostas de `/api/prefeitura` nunca são cacheadas.
- Atualizações do app: push em `main` no GitHub → deploy automático do Pages; ao recarregar, o SW atualiza a versão em cache (bump de `CACHE_VERSION` no `sw.js` quando assets mudarem — o teste de UI cobre a lista).

## 7. Desenvolvimento e diagnóstico

```sh
npm run dev            # http://127.0.0.1:8788 (serve public + proxy local)
npm test
npm run test:coverage
node --check public/js/*.js public/sw.js functions/_lib/prefeitura-proxy.js 'functions/api/prefeitura/[[path]].js' scripts/*.mjs
```

- **Sincronização falha/lenta**: testar `/api/prefeitura/secretariasEmUso` no domínio; o portal é lento (servidores ~3 MB pode levar ~30 s; folha ~17 MB ~20 s), por isso o cliente espera até 150 s e o proxy 120 s por requisição. "Verificar novidades" baixa o bundle uma vez e "Aplicar" reutiliza o preview em memória por 10 min; se o portal cair, erros 502/504 aparecem por etapa e os dados locais ficam intactos — use `.xlsx`/`.csv` como contingência.
- **Importação `.xlsx` rejeitada**: usar Chrome/Edge atualizados (`DecompressionStream('deflate-raw')`); como alternativa salvar `.csv`.
- **Armazenamento**: Configurações → “Fixar dados neste navegador”; verificar quota em DevTools → Application → Storage. Se o navegador não conceder persistência, fazer backups mais frequentes.
- **Auditoria**: Admin → Auditoria → “Verificar integridade” recalcula a cadeia HMAC; qualquer edição direta no IndexedDB quebra a cadeia.

## 8. Limites do free tier Cloudflare

- Pages: assets estáticos com requisições/banda ilimitadas, até 500 builds/mês, domínio próprio e SSL gratuitos.
- Workers/Pages Functions Free: 100.000 requisições/dia (compartilhadas na conta), 10 ms CPU/invocação, 128 MB de memória, 50 subrequests. Cada sync da Prefeitura faz poucas chamadas; sobra muita margem. Não há cobrança surpresa: ao exceder limites, requisições falham em vez de gerar fatura.
