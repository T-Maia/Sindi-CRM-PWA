import { proxyPrefeitura } from '../../_lib/prefeitura-proxy.js';

// Cloudflare Pages Function: /api/prefeitura/* -> Prefeitura API (GET only,
// whitelisted public routes). Runs on the Workers free plan (100k req/day).
export const onRequest = async ({ request, params }) => proxyPrefeitura(request, params.path || []);
