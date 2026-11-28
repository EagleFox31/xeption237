# Hébergement du site public

Le site est un build Vite statique (`dist/`), avec des pages pré-rendues et un shell SPA (`spa.html`).
Aucune fonction serveur dans ce dépôt : la logique serveur est dans Supabase (Edge Functions) et
dans le Worker `trigenys-notify` (mini-app Telegram staff).

## Deux configurations équivalentes

| Comportement | Vercel (`vercel.json`) | Cloudflare (`wrangler.jsonc` + `cloudflare/worker.js`) |
|---|---|---|
| Fichiers de `dist/` | servis tels quels | servis par Cloudflare, sans exécuter le Worker |
| `/staff`, `/miniapp/*`, `/v1/miniapp/*` | rewrites externes | relais `cloudflare/miniappProxy.js` |
| Route sans fichier (ni `/assets/`, ni extension) | `spa.html` | `spa.html` (`isSpaRoute`) |
| Asset absent | 404 | 404 |
| En-têtes de cache | — | `public/_headers` |

Toute modification d'une règle doit être faite **dans les deux** tant que Vercel reste possible.
Parité couverte par `tests/cloudflare-miniapp-proxy.test.ts`.

## Pourquoi un Worker et pas Cloudflare Pages

Sur Pages, `_redirects` s'applique **avant** les fichiers existants : `/* /spa.html 200` renvoyait
aussi la page d'accueil et les assets vers le shell (testé avec `wrangler pages dev`). Pages ne sait
pas non plus relayer vers un autre domaine. Le Worker avec fichiers statiques sert les fichiers
d'abord, et n'exécute le code que pour les URL sans fichier.

## Déployer sur Cloudflare

Prérequis : les variables `VITE_*` de production (figées au build) sont dans `.env.production.local`
(non versionné, prioritaire sur `.env` pour `vite build`).

```powershell
npx wrangler login
npm run build
npx wrangler deploy
```

`npm run build` prévient aussi les moteurs de recherche (`scripts/pingSearchEngines.mjs`).

Domaines : `routes` de `wrangler.jsonc` (*custom domains* www et apex), appliqués par
`wrangler deploy`. Ils exigent que la zone soit gérée par Cloudflare (serveurs de noms
`lorna`/`pablo.ns.cloudflare.com` chez Hostinger, qui reste le registrar) et qu'aucun
enregistrement A/CNAME n'existe déjà sur ces noms (sinon erreur 100117).

Origine du relais mini-app : `DEFAULT_MINIAPP_UPSTREAM_ORIGIN`, surchargeable par la variable
`MINIAPP_UPSTREAM_ORIGIN` du Worker.
