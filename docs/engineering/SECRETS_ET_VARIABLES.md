# Secrets et variables — où va quoi, et pourquoi

**Date** : 2026-08-25

Trois destinations, trois niveaux d'exposition. Mettre une variable au mauvais
endroit est le principal risque de ce projet.

| destination | qui la lit | qui peut la voir |
|---|---|---|
| **Secrets Supabase** | Edge Functions (Deno) | personne, côté serveur |
| **`.env` local / secret CI** | scripts Node | toi, et le runner GitHub |
| **Préfixe `VITE_`** | le navigateur | **tout le monde** |

> **La règle qui compte** : `VITE_` signifie « recopié dans le JavaScript livré ».
> Ce n'est pas un réglage, c'est la définition du préfixe. Une clé de service
> nommée `VITE_…` serait publiée sur le site à la première mise en ligne.

---

## 0. Inventaire réel par hébergeur — relevé du 2026-10-27

Noms seulement, relevés en ligne (jamais les valeurs). À refaire après tout ajout de secret.

| hébergeur | commande | secrets présents |
|---|---|---|
| **Supabase** (Edge Functions) | `npx supabase secrets list --project-ref tawnusmfyvugqczaydat` | `CAMPAY_API_TOKEN`, `CAMPAY_BASE_URL`, `CAMPAY_WEBHOOK_KEY`, `CRON_SECRET`, `DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, `GEMINI_API_KEY_FALLBACK`, `GROQ_API_KEY`, `IMEI_INFO_API_KEY`, `META_CAPI_TOKEN`, `MINIAPP_WRITES_ENABLED`, `SMTP_PASSWORD`, `SMTP_USER`, `SUPER_ADMIN_EMAILS`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_MINIAPP_LINK`, `WAHA_API_KEY`, `WAHA_BASE_URL`, `WAHA_ENABLED`, `WAHA_SESSION`, `WAHA_STAFF_GROUP_ID`, `XEPTION_NOTIFY_INGEST_KEY` + injectés : `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL`, `SUPABASE_JWKS`, `SUPABASE_PUBLISHABLE_KEYS`, `SUPABASE_SECRET_KEYS` |
| **GitHub Actions** (`EagleFox31/xeption237`) | `gh secret list` | `DATABASE_URL`, `PROJECT_TOKEN` |
| **Cloudflare** (Worker `trigenys-storage-api`) | `npx wrangler secret list -c wrangler.production.jsonc` | `MIGRATION_ENABLED`, `MIGRATION_SOURCES_JSON`, `TENANT_CONFIG_JSON`, `TOKEN_SIGNING_SECRET` — le code du Worker ne lit aucune clé Supabase |
| **Vercel** (projet `xeption237`) | `npx vercel env ls --project xeption237` | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_GTM_ID`, `VITE_ERP_MODULES_OFF`, `INDEXNOW_KEY` (reliquat `API_KEY` supprimé le 2026-10-27 ; la clé elle-même est à révoquer chez son fournisseur) |
| **`.env` local** | § 6 | voir § 3 |
| **pg_cron** | `cron.job.command` | aucun JWT ni clé en dur (5 jobs vérifiés) |

**Clé `service_role`** : présente uniquement dans Supabase (injectée) et, facultativement, le `.env` local.
Une rotation ne demande aucune mise à jour chez GitHub, Cloudflare, Vercel ni dans les jobs cron.
En revanche, désactiver les clés legacy coupe aussi `VITE_SUPABASE_ANON_KEY` (Vercel) : passer d'abord le
front sur une clé `sb_publishable_…`.

**Écarts avec le § 2** : `OPENROUTER_API_KEY` (secours vision `evaluate-device`), `IMEI_PREMIUM_API_KEY`
et `BING_SEARCH_API_KEY` ne sont **pas** définies ; `GROQ_API_KEY` reste un reliquat supprimable.

---

## 1. Pour activer le workflow de rendu — **un seul secret**

**Nom** : `DATABASE_URL`
**Où le mettre** : GitHub → `Settings` → `Secrets and variables` → `Actions` → `New repository secret`
**Où le prendre** : c'est la même valeur que dans ton `.env` local. Sinon,
Supabase → `Project Settings` → `Database` → `Connection string` → onglet `URI`.

**À quoi ça sert** : le script écrit les offres d'occasion dans
`market_used_offers`. Il accepte aussi `SUPABASE_SERVICE_ROLE_KEY`, mais
`DATABASE_URL` suffit — autant n'avoir qu'un secret à gérer.

**Est-ce délicat ?** Un secret GitHub n'est pas un fichier `.env` : il est
chiffré, masqué dans les logs, et n'est jamais livré au navigateur. C'est
l'endroit prévu pour ça. Le `.env` local, lui, est bien dans `.gitignore`
(ligne 14) — vérifié.

**Ensuite** : renommer `.github/workflows/render-market-sources.yml.example` en
`render-market-sources.yml`, et pousser. Le job tourne le lundi 04:00 UTC, et se
déclenche à la main depuis l'onglet *Actions*.

---

## 2. Secrets Supabase — Edge Functions

`Project Settings` → `Edge Functions` → `Secrets`. Aucun n'a besoin d'être dans
ton `.env`.

| variable | rôle | où l'obtenir |
|---|---|---|
| `GEMINI_API_KEY` | vision + analyse photos | aistudio.google.com/apikey |
| `GEMINI_API_KEY_FALLBACK` | 2ᵉ clé, prend le relais sur quota | idem, autre projet Google |
| `GEMINI_MODELS` | chaîne de modèles, séparés par virgules | facultatif, un défaut existe |
| `GEMINI_CREDIBILITY_MODELS` | idem pour le pré-check photo | facultatif |
| `DEEPSEEK_API_KEY` | auto-fill fiches produit (`ai-product-details`) | platform.deepseek.com |
| `DEEPSEEK_MODEL` | modèle texte DeepSeek (défaut `deepseek-chat`) | facultatif |
| `OPENROUTER_API_KEY` | secours vision Smart Troc (`evaluate-device`) | openrouter.ai |
| `OPENROUTER_VISION_MODEL` | modèle vision OpenRouter (défaut `dots-studio/dots-3-note-preview:free`) | facultatif |
| `IMEI_INFO_API_KEY` | vérification IMEI de base | dash.imei.info |
| `IMEI_PREMIUM_API_KEY` | contrôle blacklist mondial | imeicheck.net |
| `CAMPAY_API_TOKEN` · `CAMPAY_BASE_URL` · `CAMPAY_WEBHOOK_KEY` | paiement Mobile Money | tableau de bord Campay |
| `TRIGENYS_SUBSCRIPTION_WEBHOOK_URL` | relais des retours CamPay `TRGSUB-` (abonnements Trigenys) vers le service de paiement Trigenys ; sans elle, ces retours répondent 502 et CamPay renvoie | URL `/webhooks/campay` du service de paiement Trigenys |
| `CRON_SECRET` | protège les endpoints déclenchés par cron | valeur que tu choisis |
| `TELEGRAM_BOT_TOKEN` · `TELEGRAM_CHAT_ID` | relais des notifications staff vers le groupe Telegram (`notify-staff`) | BotFather / id du groupe |
| `TELEGRAM_EVENT_TYPES` | facultatif — liste `a,b,c` des types relayés sur Telegram ; **absent = tous les types de `DEFAULT_STAFF_EVENT_TYPES`** (dont `daily_digest`). S'il est défini, y ajouter `daily_digest` sinon le bilan du jour n'est jamais envoyé | valeur que tu choisis |
| `TELEGRAM_MINIAPP_LINK` · `TELEGRAM_BOT_USERNAME` | facultatifs — boutons « Gérer dans Telegram » / « Gérer avec le bot » | BotFather |
| `STAFF_DEFAULT_PASSWORD` | mot de passe initial d'un compte staff | valeur que tu choisis |
| `SUPER_ADMIN_EMAILS` | qui accède au super-admin | tes adresses |
| `BING_SEARCH_API_KEY` | recherche de prix (facultatif) | portal.azure.com |
| `AI_CHAT_CAPTCHA_AFTER` | seuil messages chatbot avant session Auth (défaut `3`) | valeur que tu choisis |
| `PUBLIC_VERIFY_BASE_URL` | URL publique des certificats | ton domaine |
| `WHATSAPP_CASH_WEBHOOK_HMAC_KEY` | signature HMAC-SHA512 des webhooks WAHA reçus par `whatsapp-cash-webhook` (≥ 32 car., même valeur que `webhooks[].hmac.key` côté WAHA) | `openssl rand -hex 32` |
| `WHATSAPP_CASH_WEBHOOK_SECRET` | alternative sans HMAC : secret partagé attendu dans `X-Webhook-Secret` (`customHeaders` WAHA) | `openssl rand -hex 32` |
| `WHATSAPP_CASH_GROUP_IDS` | groupes WhatsApp écoutés (`…@g.us`, virgules) ; vide = tous les groupes de la session | `GET /api/<session>/groups` sur WAHA |
| `WHATSAPP_CASH_AUTHOR_STORES` | JSON numéro d'auteur → code boutique, repli quand le rapport ne nomme pas la boutique | toi (`{"2376XXXXXXXX":"MFOUNDI"}`) |
| `WHATSAPP_CASH_HINT_DEFAULTS` | JSON mot d'indice → code boutique, repli quand la ligne « Boutique … » désigne plusieurs boutiques (ex. « mfoundi mall » sans 1038/1092) | toi (`{"mfoundi":"MFOUNDI"}`, décision du 16/11/2026) |
| `SUPABASE_URL` · `SUPABASE_ANON_KEY` · `SUPABASE_SERVICE_ROLE_KEY` | injectés automatiquement par Supabase | rien à faire |

**Captcha (hCaptcha)** : une seule config dans le dashboard Supabase → **Authentication → Bot Protection** (site key + secret). Le checkout, le login ERP et le chatbot (via `signInAnonymously`) réutilisent cette config — pas de secret captcha séparé dans les Edge Functions.

---

## 2 bis. Audit du 2026-08-25 — ce qui manque réellement

Comparaison entre les secrets définis sur le projet et ce que le code lit.

### ⚠️ À ajouter — conséquences concrètes

| variable | absente ⇒ | où la prendre |
|---|---|---|
| ~~`STAFF_DEFAULT_PASSWORD`~~ | **plus nécessaire** : chaque compte reçoit désormais un mot de passe aléatoire qui lui est propre, affiché une fois. La variable n'est plus lue | — |

Un seul point, en réalité. Voir la correction ci-dessous pour `IMEI_PREMIUM_API_KEY`.

### Facultatives, absence sans conséquence

| variable | comportement par défaut |
|---|---|
| `IMEI_PREMIUM_API_KEY` | **rien ne la requiert aujourd'hui** : le palier Sûreté n'est pas en vente. `TROC_TIER_SELECTOR_ENABLED = false` et `TROC_TUNNEL_TIER = 'express'` (`utils/trocPricing.ts` l. 27 et 30) — le sélecteur de formule n'est pas rendu et tout le tunnel passe en `express`. Reporté volontairement jusqu'au financement. À reprendre le jour où le drapeau repasse à `true` |
| `BING_SEARCH_API_KEY` | `get-market-trend` saute l'étape proprement |
| `PUBLIC_VERIFY_BASE_URL` | retombe sur `https://xeptionetwork.shop/verify`. Correct, mais le reste du site utilise `www.xeptionetwork.shop` — une redirection de plus sur les QR de certificat |
| `GEMINI_MODELS`, `GEMINI_CREDIBILITY_MODELS` | chaînes par défaut, sondées et à jour |
| `SNAPSHOT_BATCH_DELAY_MS`, `SNAPSHOT_MAX_MODELS` | 1500 ms et 200 modèles |
| `AI_RL_*_MAX_SESSION` / `_MAX_IP` / `_WINDOW_MIN` | quotas par défaut du garde-fou anti-abus |

### Définies mais lues nulle part

| variable | constat |
|---|---|
| `GROQ_API_KEY` | aucune fonction ne la lit. Reliquat, supprimable |
| `SMTP_USER` | `send-invoice` ne lit que `SMTP_PASSWORD` ; l'adresse est **codée en dur** (`support@xeptionetwork.shop`, ligne 174). Modifier ce secret ne change rien |

### Injectées par Supabase — rien à faire

`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`.

---

## 3. `.env` local — scripts Node uniquement

Jamais livré au navigateur. Sert aux outils en ligne de commande.

| variable | rôle |
|---|---|
| `DATABASE_URL` | migrations, scripts de vérification, moteur de rendu |
| `SUPABASE_DB_PASSWORD` | utilisé par le CLI Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | facultatif — `DATABASE_URL` fait le même travail |
| `DEEPSEEK_API_KEY` | enrichissement catalogue (scripts batch / ingestion) |
| `DEEPSEEK_MODEL` | modèle texte pour les scripts (défaut `deepseek-chat`) |
| `GEMINI_API_KEY` | optionnel — `batch-enrich-product-specs.mjs --provider=gemini` |
| `OPENROUTER_API_KEY` | optionnel — `scripts/test-openrouter-vision.mjs` |
| `OPENROUTER_VISION_MODEL` | modèle pour le script de test OpenRouter |
| `CHROME_PATH` | facultatif, si Chrome n'est pas à un emplacement standard |
| `INDEXNOW_KEY` | ping Bing / Yandex / DuckDuckGo au build. **Piège rencontré** : la déclaration était collée à la fin d'une ligne de commentaire, donc `dotenv` ignorait tout — le ping ne partait jamais, en silence. Exige aussi `public/<clé>.txt` contenant la clé |

---

## 4. Variables `VITE_` — publiées, à traiter comme telles

Elles sont dans le bundle. Vérifié sur `dist/assets/index-*.js` (lot 5, août 2026).

**Sans danger** — conçues pour être publiques :
`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (protégée par la RLS),
`VITE_ENABLE_TROC_AI`, `VITE_SUPER_ADMIN_EMAILS`.

**Lot 5 — retiré du bundle** (août 2026) :
chatbot (`ai-chat`), auto-fill produit (`ai-product-details`), vision Smart Troc
(`evaluate-device`) passent tous par les Edge Functions Supabase. Les clés
`GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY` ne doivent **jamais**
recevoir le préfixe `VITE_`.

**Attention** — `VITE_SUPER_ADMIN_EMAILS` divulgue les adresses des super-admins ;
acceptable en dev, à évaluer en prod.

**Action post-déploiement** : révoquer et recréer toute clé Google / OpenRouter
qui a déjà été exposée via un ancien `VITE_GEMINI_API_KEY` ou
`VITE_OPENROUTER_API_KEY` dans un build public.

---

## 5. Vercel

Vercel n'a besoin **que des `VITE_`** — ce sont les seules variables présentes à
la compilation du site. Ni `DATABASE_URL`, ni `SUPABASE_SERVICE_ROLE_KEY`, ni
aucun secret Supabase n'ont à y figurer : rien dans le site construit ne les lit.

---

## 6. Pour vérifier ce qui fuit réellement

```bash
npx vite build
node -e "const fs=require('fs');const{config}=require('dotenv');config({path:'.env'});
const f=fs.readdirSync('dist/assets').filter(x=>x.endsWith('.js'));
for(const k of Object.keys(process.env).filter(k=>k.startsWith('VITE_'))){
  const v=(process.env[k]||'').trim(); if(v.length<12)continue;
  const hit=f.filter(x=>fs.readFileSync('dist/assets/'+x,'utf8').includes(v));
  console.log(k.padEnd(28), hit.length?'EN CLAIR DANS LE BUNDLE':'absente');}"
```

À relancer après toute modification du `.env` : c'est la seule preuve qui vaille.
Une première version de ce contrôle ne lisait qu'un seul fichier `dist/assets` et
concluait « absente » à tort — il y en a plusieurs.

### Et pour lire le `.env` lui-même

```bash
sed -E 's/^([^=]+=)(.{0,4}).*/…/' .env
```

Ne **pas** filtrer sur `^[A-Z_]+` : ce motif rate les lignes commentées et les
déclarations mal formées. C'est ainsi qu'`INDEXNOW_KEY`, collée à un commentaire,
est restée invisible — et qu'un simple intitulé « # DeepSeek = texte » a été pris
pour une clé absente alors qu'il n'y en avait jamais eu.
