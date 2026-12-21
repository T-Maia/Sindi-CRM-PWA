import { onRequest as __api_prefeitura___path___js_onRequest } from "/home/maia/Projetos/SINTRAG/Sindi-CRM-PWA/functions/api/prefeitura/[[path]].js"

export const routes = [
    {
      routePath: "/api/prefeitura/:path*",
      mountPath: "/api/prefeitura",
      method: "",
      middlewares: [],
      modules: [__api_prefeitura___path___js_onRequest],
    },
  ]