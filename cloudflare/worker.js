/**
 * Hébergement Cloudflare (Workers + fichiers statiques), équivalent de `vercel.json`.
 *
 * Les fichiers de `dist/` sont servis d'abord par Cloudflare, sans exécuter ce script.
 * Il ne tourne que pour une URL sans fichier : relais de la mini-app staff, sinon
 * shell SPA (`spa.html`). Garder les deux configurations alignées tant que Vercel
 * reste un hébergement possible.
 */
import { resolveMiniappUpstream } from './miniappProxy.js';

/** Shell Vite brut, écrit par scripts/prerender.mjs (SPA_FALLBACK_FILE). */
const SPA_SHELL_PATH = '/spa.html';

/**
 * Même règle que le fourre-tout de vercel.json `/((?!assets/|.*\..*).*)` :
 * un asset ou un fichier absent reste un 404, une route applicative reçoit le shell.
 */
export function isSpaRoute(pathname) {
  return !pathname.startsWith('/assets/') && !pathname.includes('.');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const upstream = resolveMiniappUpstream(url, env.MINIAPP_UPSTREAM_ORIGIN || undefined);
    // `redirect: manual` : une redirection amont est renvoyée telle quelle au navigateur, comme le rewrite Vercel.
    if (upstream) return fetch(new Request(upstream, request), { redirect: 'manual' });
    if (!isSpaRoute(url.pathname)) return new Response('Not found', { status: 404 });
    return env.ASSETS.fetch(new URL(SPA_SHELL_PATH, url));
  },
};
