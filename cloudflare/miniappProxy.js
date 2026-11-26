/**
 * Relais de la mini-app Telegram staff pour l'hébergement Cloudflare (cloudflare/worker.js).
 * Équivalent des trois rewrites externes de `vercel.json`.
 */

/** Origine par défaut du Worker trigenys-notify ; surchargeable via la variable MINIAPP_UPSTREAM_ORIGIN. */
export const DEFAULT_MINIAPP_UPSTREAM_ORIGIN = 'https://trigenys-notify-staging-api.lawrynnjennifer.workers.dev';

/** `/staff` est un alias court de la page d'accueil de la mini-app. */
const PATH_ALIASES = { '/staff': '/miniapp' };

/**
 * URL amont pour une URL entrante, ou null si le chemin n'est pas relayé.
 * @param {URL} incoming
 * @param {string} [upstreamOrigin]
 */
export function resolveMiniappUpstream(incoming, upstreamOrigin = DEFAULT_MINIAPP_UPSTREAM_ORIGIN) {
  const { pathname, search } = incoming;
  const isRelayed = pathname in PATH_ALIASES || /^\/(v1\/)?miniapp(\/|$)/.test(pathname);
  if (!isRelayed) return null;
  const origin = String(upstreamOrigin).replace(/\/+$/, '');
  return `${origin}${PATH_ALIASES[pathname] ?? pathname}${search}`;
}

