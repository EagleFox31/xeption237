# Journal d'erreurs — Xeption 237

> Chaque erreur rencontrée est consignée ici : **symptôme → cause racine → résolution → comment ne plus la refaire.**
> Consulter ce fichier quand une erreur ressemble à du déjà-vu. Ajouter les nouvelles entrées en haut (plus récent en premier).

---

## 2026-10-29 — Sécurité : RPC du bot (lot 4) exécutables par tout utilisateur connecté

- **Symptôme :** après application de `20261029_001_pos_sale_troc_voucher.sql`, `normalize_voucher_lookup_ref`, `telegram_staff_troc_voucher_check` et `telegram_staff_sale_draft_open` restaient exécutables par `authenticated` (clients du formulaire troc). `telegram_staff_troc_voucher_check` renvoie nom et téléphone du client d'un bon ; la seule barrière était un `telegram_user_id` staff à deviner. `db:inventory` n'a rien signalé.
- **Cause racine :** sur Supabase, la default ACL du schéma `public` accorde `EXECUTE` **directement** à `anon`, `authenticated` et `service_role` à chaque fonction créée. `REVOKE ALL … FROM PUBLIC, anon` (motif d'`AGENTS.md`) ne retire pas le grant direct d'`authenticated`. Les fonctions recréées par `CREATE OR REPLACE` gardent leur ACL ; celles créées ou passées par `DROP` + `CREATE` repartent de la default ACL. `db:inventory` ne contrôlait que `anon`. Récidive de la famille « authenticated = staff » (entrée du 2026-10-27).
- **Résolution :** `20261029_002_revoke_bot_rpc_authenticated.sql` (`REVOKE … FROM PUBLIC, anon, authenticated` + `GRANT … TO service_role`).
- **Comment ne plus la refaire :** toute RPC réservée au bot se termine par `REVOKE ALL … FROM PUBLIC, anon, authenticated` (règle `AGENTS.md` mise à jour). Contrôle vérifiable : `npm run db:inventory`, section « RPC service_role exécutables par anon/authenticated » (préfixes `telegram_`, `_telegram_`, `_pos_`, `normalize_voucher_`), qui doit afficher `(aucune — OK)` après chaque migration du bot.

---

## 2026-10-29 — Rapport de caisse bot : ventilation physique erronée et clés SQL désynchronisées

- **Symptôme :**
  1. Lors de l'initialisation du rapport de caisse du soir dans le bot Telegram, le montant théorique d'espèces calculait aveuglément la somme de `orders.total` pour toutes les ventes POS, mélangeant les encaissements physiques et les flux Orange Money / MTN MoMo.
  2. Les lignes de détail des entrées pré-remplies affichaient des libellés d'articles et des vendeurs vides dans le formulaire du bot Telegram.
- **Cause racine :**
  1. `telegram_staff_cash_report_init` agrégeait la totalité des ventes POS sans ventiler par canal (`order_payments.channel = 'cash'`). Les ventes Mobile Money gonflaient ainsi artificiellement le solde attendu dans le tiroir physique.
  2. Incohérence contractuelle de nommage : la RPC SQL renvoyait `product_name` et `seller_name`, tandis que l'interface du bot (`telegramCashScreens.ts`) consommait `label` et `salesperson_name`.
- **Résolution :**
  1. Refonte de `telegram_staff_cash_report_init` via un CTE `sales_base` calculant `cash_amount` (uniquement `channel = 'cash'` dans `order_payments` ou fallback `payment_method = 'CASH'`) et `mobile_amount`. Seul `cash_amount` entre dans le tiroir d'espèces physique.
  2. Aliasing double côté SQL (`product_name AS label`, etc.) et lecture tolérante côté bot (`product_name ?? label`, `seller_name ?? salesperson_name`) pour garantir la robustesse face aux deux conventions.
- **Comment ne plus la refaire :** Isoler systématiquement les flux de trésorerie physique (espèces) des flux scripturaux/mobiles (OM, MoMo, virements) dans les fonctions de calcul de caisse. Valider par des tests unitaires le contrat d'interface (noms de colonnes SQL vs propriétés TypeScript) sur les RPC de rapport.

---

## 2026-10-28 — Reçu client WhatsApp : dépassement de la limite de taille par ajout post-contrôle de la mention de tronquage

- **Symptôme :** Sur un panier chargé (40 articles), le texte du reçu généré pour WhatsApp atteignait 1 628 caractères, dépassant le plafond contractuel de `MAX_RECEIPT_TEXT_LENGTH = 1600`.
- **Cause racine :** La boucle d'accumulation vérifiait la taille de `${header}${candidate}\n${footer}` par rapport à 1 600 caractères, puis ajoutait `\n• ... [autres articles tronqués]` (32 caractères) à `body` hors contrôle une fois la troncature déclenchée.
- **Résolution :** Anticipation de la mention de troncature dans le candidat testé (`testCandidate = hasMore ? `${candidate}\n${TRUNCATION_NOTICE}` : candidate`). Si l'ajout de la mention dépasse 1 600, la boucle s'interrompt et la mention s'insère dans le budget garanti.
- **Comment ne plus la refaire :** Lorsqu'une chaîne accumulée prévoit un suffixe d'avertissement conditionnel (notice de troncature, « ... et X autres »), toujours inclure ce suffixe dans le calcul de la taille maximale testée avant d'accepter le candidat. Tester systématiquement avec des collections massives (40+ items) aux frontières de la limite.

---
## 2026-10-27 — Sécurité : tables caisse/dettes ouvertes à tout utilisateur connecté (clients compris)

- **Symptôme :** revue du module caisse du bot : `store_debts`, `store_cash_reports`, `store_cash_drafts` avaient des policies `FOR ALL TO authenticated USING (true) WITH CHECK (true)`. Un client connecté (lien magique du formulaire troc, `hooks/useTradeIn.ts`) pouvait lire et modifier dettes (noms, téléphones) et rapports de caisse.
- **Cause racine :** confusion « authenticated = staff ». Dans ce projet, les clients sont aussi `authenticated` ; seul `public.is_staff_member()` identifie le staff. La migration `20261023_005` a en plus été éditée après application (disque ≠ prod).
- **Résolution :** `20261027_001_store_cash_rls_staff_only.sql` : suppression des policies ouvertes, `REVOKE ALL` à `PUBLIC`/`anon`/`authenticated`, accès complet `service_role` (bot), lecture seule staff via `is_staff_member()`.
- **Comment ne plus la refaire :** règle 1 et 2 de `AGENTS.md` § « Règles de livraison — tout agent » ; `npm run db:inventory` après toute migration qui crée une table ou une policy.

---

## 2026-10-23 — Notifications : Clôture de caisse non diffusée sur WhatsApp par absence d'alias Trigenys Notify et attente passive d'un clic manuel

- **Symptôme :** Lors de la validation de clôture de caisse dans le bot Telegram, le rapport partait bien dans le groupe Telegram Staff, mais pour WhatsApp le système proposait uniquement un bouton d'ouverture manuelle de lien wa.me, sans diffusion d'événement automatique vers le groupe WhatsApp de l'équipe.
- **Cause racine :**
  1. `store_cash_report` n'était pas déclaré dans `WAHA_DEFAULT_EVENT_TYPES` ni mappé dans `NOTIFY_EVENT_ALIASES` de l'adaptateur Trigenys Notify (`_shared/staffNotifyChannels/waha.ts`).
  2. `toNotifyEvent` rejetait les notifications financières avec `UNSUPPORTED_NOTIFY_EVENT`.
  3. L'action de soumission `actionCashReportSubmit` se contentait d'une insertion en base sans émission directe vers le point d'ingestion Trigenys Notify (`DISPATCH_URL`).
- **Résolution :**
  1. Ajout de `store_cash_report: 'cash_report.closed'` dans `NOTIFY_EVENT_ALIASES` et dans `WAHA_DEFAULT_EVENT_TYPES`.
  2. Extraction canonique des faits financiers dans `staffNotifyFacts.ts` (`closingCashXaf`, `totalInflowXaf`, `totalOutflowXaf`, `actor`).
  3. Déclenchement automatique de l'événement dès validation de la clôture via `wahaChannel.send(...)` vers Trigenys Notify, qui prend le relais pour router vers le groupe WhatsApp dédié.
- **Comment ne plus la refaire :** Ne jamais forcer un caissier à faire du copier-coller ou du partage manuel pour un processus critique d'entreprise. Tout événement métier de clôture doit être émis comme un événement canonique dans la file outbox et acheminé automatiquement par le bus multi-canal (Telegram + Trigenys Notify / WhatsApp).

---

## 2026-10-23 — Bot Telegram : Absence de validation typée dans les wizards de saisie et troncature des abréviations de montants (k/M)

- **Symptôme :**
  1. Lors de la saisie d'un rapport de caisse / dette client, la saisie `125k` était tronquée à `125 FCFA` au lieu de `125 000 FCFA` par `parseFloat`.
  2. À l'étape demandant le produit/modèle d'appareil, la saisie d'un montant (ex: `250k`) était prise aveuglément comme nom de modèle (`Raoul Kamba — 250k`) sans vérification dans le catalogue de stock.
- **Cause racine :**
  1. `parseAmount` utilisait un parsing primitif sans gestion des multiplicateurs courants (`k`, `M`, `million`).
  2. Absence de validation contextuelle par étape dans les prompts conversationnels Telegram (aucun garde-fou vérifiant si la chaîne est un montant, un nom ou un modèle).
  3. Absence de vérification catalogue pour qualifier les produits (in-catalogue vs hors catalogue).
- **Résolution :**
  1. `parseAmount` étendu avec multiplicateurs `k` (x1 000), `m`/`M`/`million` (x1 000 000), gestion des décimales et des additions (`125k + 25k`).
  2. `isLikelyAmount` et `isValidCustomerName` intégrés à `parseCustomerNameAndPhone` et au routeur Telegram pour rejeter les montants saisis à la place d'un nom ou d'un produit, avec réitération du prompt sans perte du draft.
  3. Interrogation du catalogue via `telegram_search_products_fuzzy` : si absent, suffixage systématique par `(Hors catalogue)` et notification explicite du vendeur.
- **Comment ne plus la refaire :** Règle d'or de conception bot/wizard : chaque invite utilisateur doit avoir un type de domaine strict (Name, Product, Amount, Phone). Ne jamais avancer d'étape si la saisie correspond au type d'une autre étape (ex. montant au lieu de produit). Consigner et tester unitairement chaque helper de parsing dans `tests/telegram-cash-report.test.ts`.

---

## 2026-10-22 — CI ciblée stockage : lockfile désynchronisé et postbuild dépendant des secrets

- **Symptôme :** la première validation du pilote Trigenys Storage échoue avant la compilation : npm ci refuse le package-lock.json existant (@emnapi/core et @emnapi/wasi-threads manquants). Après passage à npm install, la compilation Vite réussit, mais npm run build exécute le postbuild lié à Supabase et échoue car le runner de PR n'a volontairement pas les secrets .env de production.
- **Cause racine :** dette antérieure de synchronisation du lockfile, et CI pilote déclenchant une étape d'exploitation Supabase qui n'est pas nécessaire pour tester un changement uploadService.ts ; périmètre de validation trop large (anti-pattern RAIDER).
- **Résolution du pilote :** CI limitée à npm install --ignore-scripts + npx vite build ; aucun secret Supabase injecté dans GitHub Actions.
- **Prévention :** distinguer frontend build et postbuild Supabase ; corriger séparément le lockfile pour restaurer npm ci et la reproductibilité. Conserver VITE_TRIGENYS_STORAGE_ENABLED à false jusqu'à la validation E2E de l'upload staff.

---

## 2026-10-22 — Alertes WhatsApp génériques et horodatage instable

**Symptôme** : les alertes WhatsApp ne précisent pas le produit, le stock restant ni l'auteur, contrairement au message déjà enregistré pour Telegram. Un réessai de l'adaptateur recrée aussi la date de l'événement, ce qui peut être rejeté par l'empreinte immuable du destinataire après une livraison partielle.

**Cause racine** : le producteur supprimait tous les détails et utilisait l'heure d'envoi ; Trigenys Notify ne recevait donc qu'un type d'alerte générique.

**Résolution** : extraire seulement les faits métier reconnus de l'instantané de notification, relire sa date de création en un lot pour WhatsApp, puis formater les champs contrôlés dans Trigenys Notify. Aucun corps libre ni fragment client/contact n'est recopié. Le relais et la mise en forme Telegram restent inchangés.

**Comment ne plus la refaire** : tests de contrat entre source et destinataire, invariance du payload pendant les réessais, refus des instantanés sans date persistée, quantité zéro, détails troc/marketplace sans identité client, et nom de produit avec modèle/année qui ne doit pas être pris pour un numéro de téléphone. Déployer d'abord le consommateur compatible. Aucun ancien stock n'est affiché sans instantané qui le capture.


## 2026-10-20 — Migration `20261020_005` : délimiteur `$` au lieu de `$$`

**Symptôme** : `npm run db:apply` → `syntax error at or near "$"` (ligne `AS $`). La transaction
a échoué en bloc, rien n'a été appliqué.

**Cause racine** : 2 des 3 fonctions de la migration avaient `AS $` / `$;` au lieu de `AS $$` /
`$$;` — `$$` mangé à l'écriture du fichier (expansion shell : `$$` = PID). Ni les tests de la PR
ni la CI ne parsent le SQL : l'erreur n'apparaît qu'à l'exécution sur Postgres.

**Résolution** : délimiteurs corrigés, migration appliquée et vérifiée (2 tables, 3 RPC
exécutables par `service_role` seulement).

**Comment ne plus la refaire** : `tests/unit/migrationDollarQuotes.test.ts` refuse tout
délimiteur `$` isolé dans `supabase/migrations/`. Écrire le SQL avec l'outil d'écriture de
fichier (jamais via un heredoc ou une chaîne shell non quotée).

---

## 2026-10-19 — `gtm-setup-tags.mjs` : IDs GTM faux dans l'en-tête du script

- **Symptôme** : preflight du script en échec trois fois de suite : `Account ID 6578376268 PAS trouvé`, puis `Container ID 284954836 PAS trouvé`, puis `Workspace ID 2 PAS trouvé`.
- **Cause racine** : les IDs écrits en dur dans l'en-tête comme exemple de commande avaient été mal recopiés (account `6378376268`, container `264934838`). Le workspace, lui, change après chaque publication GTM (2 → 5) : une valeur figée finit forcément périmée.
- **Résolution** : en-tête corrigé avec l'account et le container ; relance avec `GTM_WORKSPACE_ID=5`. Le preflight (lecture seule, liste les IDs réels) a évité toute écriture au mauvais endroit.
- **Comment ne plus la refaire** : prendre les IDs dans l'URL GTM (`#/container/accounts/<account>/containers/<container>/workspaces/<ws>`) au moment de lancer le script, sans se fier à un exemple écrit. Toujours garder le preflight lecture seule avant les écritures distantes.

---

## 2026-09-23 — Double-submission : `useState` lâche face au double-tap

- **Symptôme (potentiel)** : race window entre le click utilisateur et le flip du state `isProcessing`. Entre `onClick → setIsProcessing(true)` et le re-render du bouton `disabled`, React batche l'update : ~0–50 ms où un deuxième click peut passer. Risque : deux appels à `create_order_atomic` → deux commandes créées, deux débits stock, deux factures.
- **Cause racine** : la seule garde côté client était un `useState([isProcessing])` propagé par les règles de rendu React. useState est asynchrone (batched updates). Un `useRef` est synchrone.
- **Résolution** : garde `useRef<Promise | null>` dans `useOrderProcess.submitOrder`. Si une requête est en vol, les suivantes **retournent la même promesse** → RPC appelée une seule fois, UI voit un résultat positif sur toutes les soumissions parasites. Testé manuellement par double-tap rapide.
- **Comment ne plus la refaire** : **toute action irréversible côté serveur** (payment, commande, stock, notification externe, email, publication) **doit être protégée par un `useRef` synchrone côté UI** en plus du `useState([isLoading])` pour l'UX. Pattern à reprendre : `inFlightRef` qui porte la promesse en cours. Documenté dans `QA_ORDER_FLOW.md` §2.

---

## 2026-09-23 — Migration : FK UUID → table dont `id` est en fait TEXT (CHECK compatibility)

- **Symptôme** : `apply-migration` sortait un `✗` nu (sans message), puis après fix du quoting du path, le CLI Supabase révélait : `ERROR 42804: foreign key constraint "..._fkey" cannot be implemented. Key columns "request_id" and "id" are of incompatible types: uuid and text.` Migration `trade_in_status_history` déclarait `request_id UUID REFERENCES trade_in_requests(id)`.
- **Cause racine** : `trade_in_requests.id` est `TEXT` (contient des valeurs qui RESSEMBLENT à des UUID). Confusion « ressemble à » → « est ». La convention AGENTS.md ligne 125 l'avait anticipé : « products.id est text (valeurs de forme UUID), alors que trade_in_requests.trade_in_model_id est uuid. Le type d'une colonne de liaison doit matcher exactement la colonne référencée ». Je ne l'avais pas introspecté avant d'écrire la migration.
- **Résolution** : `request_id TEXT NOT NULL REFERENCES public.trade_in_requests(id) ON DELETE CASCADE`.
- **Comment ne plus la refaire** : **avant toute FK, requêter `information_schema.columns` sur la colonne cible** — ne jamais supposer `uuid` par convention. Commande à sauver : `select column_name, udt_name from information_schema.columns where table_schema='public' and table_name='<table>' and column_name='id'`. Si prod bloqué pour auto-mode, extraire du dump migrations ou demander explicitement au user de valider.

---

## 2026-09-23 — Supabase CLI Windows : path avec espaces tronqué silencieusement

- **Symptôme** : `apply-migration.mjs` affichait `failed to read SQL file: open C:\Users\jakaa\Documents\Projets: The system cannot find the file specified.` sur un chemin `C:\Users\jakaa\Documents\Projets Dell XPS\xeption-app\...`. Le CLI tronquait au premier espace, cherchait un fichier `Projets` au lieu de `Projets Dell XPS\...\migration.sql`. Avant ça, le script affichait un `✗` nu quand pg timeout (ETIMEDOUT sur le pooler), masquant la cause réelle.
- **Cause racine** : `spawnSync('npx', [..., '-f', filePath], { shell: true })` sur Windows concatène les args avec des espaces simples. Si `filePath` contient un espace, le shell le découpe en plusieurs args. Le CLI Supabase (binaire Go) reçoit alors `-f` + `C:\Users\jakaa\Documents\Projets` + le reste comme args séparés et perdus.
- **Résolution** : patcher `scripts/apply-migration.mjs` pour quoter les paths contenant des espaces avant de les passer à `spawnSync` en mode shell. `const quoted = filePath.includes(' ') ? '"' + filePath + '"' : filePath;`.
- **Comment ne plus la refaire** : **`shell: true` + args array = piège sur Windows**. Soit on quote manuellement, soit on passe `shell: false` et un vrai array d'args (mais alors `npx` doit être résolu via son chemin absolu). Règle : tout `spawnSync(..., { shell: true })` qui reçoit un path utilisateur DOIT quoter ce path. Les projets ouverts dans `Projets Dell XPS\` sont la norme chez ce user — le path avec espaces n'est pas une édge case.

---

## 2026-08-23 — Méthode : conclusions publiées avant la fin de la vérification (6 revirements)

- **Symptôme** : sur une même session, six affirmations contredites peu après. « Le baseline des 49 migrations est fiable » (5 vérifiées sur 49) · « la connexion DB est bloquée par l'environnement » (×2) · « il n'y a aucun gating par rôle » · « activer la RLS suffit » · « l'étape 1 = 3 failles » (5 le message suivant) · conseil d'interroger la consultante externe (c'était l'utilisatrice). Le user a fini par dire : « depuis là tu changes tout le temps d'avis ».
- **Cause racine** : affirmer puis vérifier, au lieu de vérifier puis affirmer. Deux variantes précises : (a) **conclure d'une absence de résultat sur un grep trop étroit** — `grep role adminMenuConfig.ts` ne renvoyait rien, or la logique était dans `utils/adminAccess.ts` ; (b) **généraliser un échantillon** — 5 migrations contrôlées, conclusion étendue à 49. Aggravant : la roadmap contredisait mon propre rapport d'audit écrit 2 jours plus tôt, qui classait déjà `brands`/`product_ranges`/`customers` en 🟠 Élevé.
- **Résolution** : outil `npm run db:verify` (fichiers → base) et `npm run db:inventory` (base → fichiers) pour ne plus raisonner par échantillon ; recensement explicite des faits vérifiés vs non vérifiés remis au user.
- **Comment ne plus la refaire** : (a) **avant d'affirmer qu'une chose n'existe pas, chercher par symbole dans TOUT le repo** (`Grep` sur le nom de la fonction), jamais dans un seul fichier supposé. (b) **Ne jamais extrapoler d'un échantillon à un ensemble** — soit on vérifie tout par script, soit on énonce le taux de couverture réel dans la phrase. (c) **Relire ses propres documents antérieurs avant d'écrire une synthèse** qui les recoupe. (d) Marquer l'incertitude dans la phrase même, pas après la question du user.

---

## 2026-08-23 — Supabase RLS : `signInAnonymously` donne le rôle `authenticated`, pas `anon`

- **Symptôme** : conseil initial « activer la RLS sur `products` suffit, les policies staff existent ». Faux : les policies d'écriture sont `TO authenticated USING (true)`, et le checkout public appelle `supabase.auth.signInAnonymously()` (`hooks/useOrderProcess.ts:31`).
- **Cause racine** : chez Supabase, un utilisateur **anonyme** est authentifié — il porte le rôle Postgres `authenticated` (avec `is_anonymous: true` dans le JWT), pas `anon`. Une policy `TO authenticated USING (true)` est donc ouverte à tout visiteur qui déclenche une connexion anonyme — ce que le site fait tout seul au tunnel de commande. Le même piège s'aggrave à l'arrivée des comptes clients acheteurs : « connecté » cessera de vouloir dire « staff ».
- **Résolution** : adosser les policies d'écriture à une **appartenance réelle au staff**. `staff.id` est un uuid autonome (≠ `auth.users.id`) → jointure par email : `EXISTS (SELECT 1 FROM public.staff s WHERE lower(s.email) = lower(auth.jwt() ->> 'email'))`. Validé par simulation en transaction annulée : staff → autorisé, session anonyme → refusée, futur client → refusé.
- **Comment ne plus la refaire** : **ne jamais assimiler `authenticated` à « membre du staff »**. Toute policy d'écriture sensible doit vérifier une appartenance explicite, jamais le simple fait d'avoir une session. Tester une policy AVANT de l'activer via `BEGIN; SELECT set_config('request.jwt.claims', …, true); … ROLLBACK;`.

---

## 2026-08-23 — Script `.mjs` sans `dotenv` : erreur réseau trompeuse, diagnostic à côté

- **Symptôme** : `The server does not support SSL connections`, puis `AggregateError [ETIMEDOUT]` sur des scripts DB ad hoc, alors que `npm run db:introspect` fonctionnait. Conclusion erronée annoncée au user : « l'environnement/le sandbox bloque la connexion » — deux fois, dont une où j'ai renoncé à une requête qu'il demandait.
- **Cause racine** : les scripts ad hoc n'appelaient pas `dotenv.config()`. Sans lui `process.env.DATABASE_URL` est vide, `resolveDatabaseUrl()` retombe sur une construction depuis `SUPABASE_DB_PASSWORD` (absent aussi) et produit une URL bancale → la connexion aboutit sur autre chose qu'un Postgres, d'où un message d'erreur qui parle de SSL ou de timeout et **oriente vers le réseau**. `db-introspect.mjs` et `apply-migration.mjs` marchaient parce qu'eux chargent `.env`.
- **Résolution** : `dotenv.config({ path: resolve(root, '.env') })` en tête de script. Ajout d'un handler d'erreur qui affiche `err.detail`, `err.hint` et la pile — c'est lui qui a révélé le vrai `ETIMEDOUT` derrière un `✗` vide.
- **Comment ne plus la refaire** : (a) **tout script `.mjs` qui parle à la base charge `.env`** — copier l'amorçage de `db-introspect.mjs`, ne pas repartir de zéro (règle ajoutée dans `AGENTS.md`). (b) **Ne jamais imputer un échec à l'environnement tant qu'un script voisin fonctionne** : la différence est dans le code, pas dans le réseau. (c) Ne jamais logger `err.message` seul — un message vide masque la cause.

---

## 2026-08-21 — Conception Cadrage IMEI CAMCIS : Scraping illusoire, duplication Luhn & pricing sur source déclarative

- **Symptôme** : Propositions initiales de cadrage irréalistes (tentative de scraping serveur via Turnstile, création d'une 2e Edge Function `verify-camcis-imei`, 6e copie Luhn, cache TTL 30j, pricing ferme sur saisie client).
- **Cause racine** : (1) Absence d'inspection préalable de la codebase existante (`TrocQuickForm.tsx` et `check-imei/index.ts` contenaient déjà l'IMEI et le provider cascade). (2) Méconnaissance de Cloudflare Turnstile (bloque 100% des requêtes serveur automatiques). (3) Absence de distinction entre estimation déclarative client et engagement financier opposable. (4) Oubli des frontières d'environnement (Vite `src/` vs Deno `supabase/functions/`).
- **Résolution** : (1) Séquencement 2-Phases (Phase 1 assistée humain/CSV, Phase 2 API officielle B2B). (2) Factorisation Luhn étanche en 2 fichiers (`utils/imei.ts` pour Vite, `supabase/functions/_shared/imei.ts` pour Deno). (3) Règle de source typée `CamcisSource` (`user_declarative` non opposable vs `staff_verified` opposable). (4) Bloc `customsStatus` orthogonal dans `check-imei`. (5) RLS stricte (`service_role`) et migrations SQL additives.
- **Comment ne plus la refaire** : (a) **Toujours introspecter la codebase ET la base réelle AVANT de concevoir un plan**. (b) **Ne jamais planifier un scraping serveur contre un service protégé par Captcha/Turnstile sans jeton API**. (c) **Ne jamais engager d'argent sur une donnée déclarative utilisateur (`user_declarative`)**. (d) Respecter les frontières d'importation entre le bundler Front et les Edge Functions.

---

## 2026-06-15 — Troc : prix client ≠ admin + paiement orphelin (refus invisible)

- **Symptôme** : (A) client voit 74/140k, admin affiche 0/100, 0 F « Modèle non référencé ». (B) un appareil refusé mais **payé** (Nokia) n'apparaît nulle part en admin.
- **Cause racine** : (A) `save-trade-in` ne fait pas confiance au prix du front et le **re-cherche** par `model_name ilike *Xiaomi 14T*` — or le catalogue contient `Xiaomi 14 T` (espace) → pas de match → `no_base_price` → refus serveur. (B) le tunnel est **PAYER → ÉVALUER** ; un refus côté client n'appelle jamais `persist()` → aucun dossier créé, mais le paiement a eu lieu.
- **Résolution** : (A) le front envoie `tradeInModelId` (id catalogue) → le serveur lit le `base_price` **par id** (exact, toujours server-side). (B) **pré-check âge AVANT paiement** (`precheckTooOld` à l'étape IMEI → refus « trop ancien » avant de payer) + **auto-save de tout refus post-paiement** (le dossier devient visible en admin).
- **Comment ne plus la refaire** : (a) ne jamais re-résoudre une donnée par **matching de nom fragile** quand un **id** existe — passer l'id et lire en base. (b) **Tout paiement doit produire un enregistrement traçable** — jamais d'action payante sans dossier persisté. (c) Quand un refus est possible, **bloquer AVANT le paiement** (UX + anti « arnaque »).

---

## 2026-06-15 — Build cassé : `*/` dans un commentaire JSDoc ferme le bloc

- **Symptôme** : `[plugin:vite:esbuild] Transform failed — Expected identifier but found "*"` sur `utils/modelKey.ts`, à la ligne d'un commentaire.
- **Cause racine** : le commentaire contenait `market_*/phone_releases` → la séquence `*/` **ferme le bloc `/** … */` prématurément** → le texte suivant est interprété comme du code → erreur de parse.
- **Résolution** : insérer un espace → `market_* / phone_releases` (casse la séquence fermante).
- **Comment ne plus la refaire** : **ne jamais écrire `*/` dans un commentaire** (motifs glob `dossier/*`, chemins, regex commentées). Mettre un espace (`* /`) ou reformuler. Piège classique quand on documente des patterns de fichiers/tables.

---

## 2026-06-15 — Scraping prix marché : source morte depuis 6 ans (jumia.cm)

- **Symptôme** : `market-price-intel` renvoie **0 offre** même pour un modèle ultra-courant (Galaxy S23) → tout passe en `no_base_price` (refus Troc) et le cron snapshots écrit 0 ligne (`processed:32, written:0, skipped:32`).
- **Cause racine** : la liste de sources (`sourceConfigs`) mène avec **`jumia.cm`**, or **Jumia Cameroun a fermé en novembre 2019** (le domaine ne sert plus de boutique). Les 2 autres (`glotelho.cm`, `kmerphone.com`) sont vivants mais **rendus en JavaScript** → un `fetch` HTML serveur ne voit aucun prix. De plus, toute la pipeline Wayback de `get-market-trend` cible Jumia → 100% futile.
- **Résolution** : ✅ confirmée. (1) Retiré `jumia.cm` de `market-price-intel`. (2) **Cause technique secondaire** : le scraper envoyait un User-Agent bidon `'Mozilla/5.0 (XEPTION Market Intel)'` → bloqué par Cloudflare des sites marchands. Remplacé par un vrai UA Chrome + `Accept-Language` (constante `BROWSER_HEADERS`). Résultat : kmerphone renvoie un prix réel (test Galaxy A07 → `referencePrice 73 500`, `offersCount 1`).
- **Comment ne plus la refaire** : (a) **vérifier qu'une source externe est vivante AVANT d'en dépendre** — une dépendance data peut mourir sans bruit (le code ne crashe pas, il renvoie du vide). (b) **Toujours envoyer un vrai User-Agent navigateur** pour le scraping — un UA custom = blocage Cloudflare silencieux. (c) Tester avec un modèle connu et alerter si 0 résultat persistant.
- **Reste** : la pipeline Wayback de `get-market-trend` cible toujours Jumia (mort) → à recibler/retirer séparément.

---

## 2026-06-15 — `weekSeed` : rotation alignée sur le mauvais jour

- **Symptôme** : test unitaire rouge — lundi 15/06 et vendredi 19/06 produisaient deux seeds différents (`202623` vs `202624`) alors qu'ils sont dans la même semaine.
- **Cause racine** : `weekOfYear` calculait `(date - 1er janvier) / 7 jours`. Le 1er janvier 2026 étant un **jeudi**, les frontières de semaine tombaient le jeudi, pas le lundi.
- **Résolution** : remplacé par `mondayOfWeek()` qui ancre explicitement sur le lundi (`(getDay() + 6) % 7`), seed = `YYYYMMDD` de ce lundi.
- **Comment ne plus la refaire** : pour toute logique « par semaine », **ancrer sur un jour réel** (lundi), jamais sur « N jours depuis une date arbitraire ». Et **écrire le test des frontières** (même semaine / semaines voisines) — c'est lui qui a attrapé le bug.

---

## 2026-06-15 — npm install : `UNABLE_TO_VERIFY_LEAF_SIGNATURE`

- **Symptôme** : `npm install sonner` échoue avec `npm error code UNABLE_TO_VERIFY_LEAF_SIGNATURE` (request to registry.npmjs.org failed, unable to verify the first certificate).
- **Cause racine** : proxy / certificat d'inspection réseau sur cette machine qui intercepte les requêtes HTTPS vers le registre npm. Pas un bug npm ni du package.
- **Résolution** : `npm config set strict-ssl false` → `npm install` → `npm config set strict-ssl true` (restaurer juste après).
- **Comment ne plus la refaire** : sur cette machine, tout `npm install` peut nécessiter ce contournement temporaire. **Toujours restaurer `strict-ssl true`** après l'install pour ne pas laisser la sécurité désactivée. À terme : installer le certificat racine de l'entreprise dans le store et utiliser `--use-system-ca`.

---

## 2026-06-15 — TS : narrowing perdu avec optional chaining

- **Symptôme** : tentation d'ajouter `product.reviews!.length` (non-null assertion) dans le bloc d'affichage des étoiles.
- **Cause racine** : `(product.reviews?.length ?? 0) > 0` ne **narrow pas** `product.reviews` à non-`undefined` dans le bloc → TS oblige le `!`.
- **Résolution** : utiliser la chaîne `product.reviews && product.reviews.length > 0 && product.rating != null` qui narrow proprement `reviews` ET `rating` → plus aucun `!`.
- **Comment ne plus la refaire** : préférer le narrowing par `&&` (truthiness directe) plutôt que `?.` quand on a besoin d'accéder à la propriété ensuite. Un `!` ajouté est un signal qu'une meilleure condition existe.

---

## 2026-08-24 — Diagnostiquer une Edge Function sur sa source au lieu de son déploiement

- **Symptôme** : `000000000000000` passait la vérification IMEI et renvoyait « Apple iPhone 15 ». J'ai lu la source de `check-imei`, trouvé le garde-fou `isTrivialTestImei` en place, et conclu que le front laissait passer — diagnostic faux.
- **Cause racine** : le garde-fou existait **sur disque mais pas en production**. `utils/imeiValidation.ts` et `supabase/functions/_shared/imeiValidation.ts` étaient **non suivis par git** (`??`) : écrits, jamais commités, jamais déployés. La fonction en ligne datait d'avant. Deuxième cause empilée : Luhn n'est qu'une somme de contrôle, quinze zéros donnent une somme de 0 donc divisible par 10 — Luhn valide. Le fournisseur externe a alors répondu avec 0.92 de confiance sur un TAC inexistant, et le résultat est parti en `tac_cache`.
- **Résolution** : appeler la fonction **déployée** avec les cas de test (`fetch` sur `/functions/v1/check-imei`) au lieu de raisonner sur la source. Puis renforcer `isTrivialTestImei`, poser le filtre de cache dans `dbTacWrite`, purger la ligne empoisonnée, **et redéployer** — sans quoi la purge se serait annulée au premier faux IMEI.
- **Comment ne plus la refaire** : pour tout code exécuté ailleurs (Edge Function, cron, RPC), **la source n'est pas la vérité — le runtime l'est**. Deux réflexes : `git status` sur le dossier concerné (un `??` ou un ` M` signifie « pas ce qui tourne »), et un appel réel à l'endpoint avant de formuler un diagnostic. Corollaire : une correction en base et son garde-fou applicatif se déploient **ensemble**, sinon la correction est éphémère.
- **Piège annexe** : n'inférer une règle métier ni d'une intuition ni d'un seul exemple. J'ai écrit « un vrai TAC ne commence jamais par 00 » ; la table contenait `00499901` = CHUWI CW-Vi7 (source osmocom). La règle aurait empêché la mise en cache d'appareils réels. Les données du projet réfutent l'intuition — les interroger d'abord.

---

## 2026-08-24 — Sonder un modèle avec la mauvaise clé, et croire `models.list`

- **Symptôme** : après avoir corrigé les slugs Gemini retirés, l'évaluation complète répondait toujours `gemini_http_404` — sur un modèle que je venais pourtant de tester avec succès.
- **Cause racine** : deux hypothèses fausses, empilées. (1) Je testais les modèles avec `VITE_GEMINI_API_KEY`, la clé du **front** ; l'Edge Function utilise `GEMINI_API_KEY`, une autre clé **aux droits différents**. `gemini-2.5-flash` répondait avec l'une et renvoyait 404 avec l'autre. (2) J'ai ensuite vérifié la disponibilité via `GET /v1beta/models`, qui annonçait `gemini-2.5-flash` comme servi, alors que `generateContent` répondait `This model is no longer available to new users`. **Figurer dans la liste ne prouve pas que le modèle répond.**
- **Résolution** : ajouter un paramètre `probeModels` au `healthCheck` de la fonction, qui exécute un vrai `generateContent` minimal (`maxOutputTokens: 1`) **avec la clé que la fonction utilise réellement**. Dix candidats sondés d'un coup ont donné la liste exacte de ce qui marche, et les chaînes ont été calées dessus.
- **Comment ne plus la refaire** : sonder une capacité **avec le credential du code concerné**, jamais avec un homonyme qui traîne dans `.env` — un nom de variable proche ne garantit pas la même valeur ni les mêmes droits. Et préférer une sonde qui **exerce** la capacité à une sonde qui la **déclare** : un endpoint de listing décrit une intention, pas un état.
- **Effet de bord utile** : l'ancien `healthCheck` répondait « ready » sur simple présence d'une clé — il annonçait donc le pipeline sain pendant qu'il était entièrement par terre. Un contrôle de santé qui ne peut pas échouer ne sert à rien.

---

## 2026-08-24 — Attribuer un fournisseur d'après le nom du module

- **Symptôme** : le cadrage `CADRAGE_CLES_IA_COTE_SERVEUR.md` annonçait **trois** fonctionnalités hors service par modèle Gemini retiré. Il n'y en avait que deux.
- **Cause racine** : j'ai déduit le fournisseur du fait que `ProductEditorOverlay.tsx` et `productIngestionFunnel.ts` importent depuis `services/geminiService.ts`. Or `generateProductDetails`, dans ce même fichier, appelle `deepseekChatJson` — et le commentaire juste au-dessus le dit noir sur blanc : « Génère un ou plusieurs champs produit via **DeepSeek** ». Je l'avais sous les yeux dans un résultat de recherche antérieur et je ne l'ai pas lu.
- **Résolution** : vérifier, dans le corps de chaque fonction, quel client est réellement appelé, puis corriger le tableau du cadrage (points 4 et 5 = DeepSeek, qui fonctionne) et ajouter `services/deepseekClient.ts` comme sixième point d'appel — sa clé est exposée au même titre que les autres.
- **Comment ne plus la refaire** : **le nom d'un module ne dit pas ce que chacune de ses fonctions appelle.** Un fichier historique accumule des fournisseurs au fil du temps. Pour établir un périmètre, remonter jusqu'à l'appel réseau de chaque fonction — pas jusqu'à la ligne d'import du composant qui l'utilise.
- **Effet secondaire** : le périmètre a paru plus alarmant qu'il n'était. Sur un document destiné à arbitrer un chantier, surestimer coûte autant que sous-estimer.

---

## 2026-08-25 — Affirmer qu'une fonctionnalité est en vente sans vérifier son drapeau

- **Symptôme** : j'ai soutenu à l'utilisateur que le palier « Sûreté » était sélectionnable par les clients et qu'il vendait donc une vérification blacklist non exécutée. C'était faux, et je l'ai maintenu après une première objection de sa part.
- **Cause racine** : j'ai trouvé `TierSelector.tsx` avec sa ligne `'Vérif IMEI blacklist mondiale'`, puis `TrocPage.tsx` qui l'importe et le rend, et j'ai conclu. Je n'ai pas lu la condition qui gouverne ce rendu : `TROC_TIER_SELECTOR_ENABLED = false` (`utils/trocPricing.ts` l. 27). Le tunnel force `TROC_TUNNEL_TIER = 'express'` (l. 30). Le composant existe, est importé, est rendu dans le JSX — et n'atteint jamais l'écran.
- **Résolution** : remonter jusqu'à la **valeur** du drapeau, pas seulement jusqu'au point de rendu. Vérifier aussi les autres occurrences (`check-imei` l. 704 n'était qu'un libellé de journal, `ImeiCertifFlow` utilise `tier: 'certif'`) avant de conclure qu'un chemin est vivant.
- **Comment ne plus la refaire** : **« importé et rendu » ne veut pas dire « atteignable »**. Un drapeau de fonctionnalité, une condition de branche ou une route non montée suffisent à rendre du code mort. La chaîne à remonter est : définition → import → rendu → **condition** → **valeur de la condition**. S'arrêter avant la dernière étape, c'est deviner.
- **Aggravant** : l'utilisateur m'avait dit « je crois que c'est gelé et inutilisé pour l'instant ». C'était une information de première main sur son propre projet, et je l'ai contredite au lieu de la prendre comme une piste à vérifier. Il m'a aussi rappelé que je n'avais consulté ni les docs, ni AGENTS.md, ni ma mémoire — où cette classe d'erreur est déjà consignée.

---

## 2026-08-25 — Conclure sur une configuration externe d'après une sonde unique

- **Symptôme** : j'ai annoncé que « Bot Protection n'est pas activé » et que le captcha du chatbot était donc inerte. Le tableau de bord Supabase montrait le contraire, capture à l'appui.
- **Mesure** : `POST /auth/v1/signup` corps vide → **HTTP 200 + access_token** à 12h. La même requête, forme strictement identique, → **HTTP 400 `captcha_failed`** quelques minutes plus tard, comme les deux autres points d'entrée testés.
- **Cause racine** : la sonde était correcte, la conclusion trop ferme. Un réglage de service externe est un **état à un instant t**, pas une propriété du système : il change sans que le dépôt bouge, et une mesure unique ne dit rien de sa stabilité. J'ai présenté un instantané comme un fait établi.
- **Résolution** : rejouer la forme exacte de la sonde initiale pour distinguer « ma méthode était fausse » de « l'état a changé ». Ici la forme identique donnait un résultat opposé : c'est donc l'état qui a bougé, et le protocole était bon.
- **Comment ne plus la refaire** : pour une configuration hors dépôt (tableau de bord d'un fournisseur, secret, drapeau distant), **dater la mesure dans la phrase** et la présenter comme telle — « mesuré à telle heure » et non « c'est désactivé ». Et lorsqu'un utilisateur produit une capture qui contredit la mesure, remesurer avant de discuter : c'est plus rapide et ça tranche.
- **Ce qui a bien fonctionné** : le test `T-X17` ajouté à la recette encode exactement cette vérification. Il échouait, il passe maintenant — c'est le bon endroit pour ce genre de contrôle, plutôt qu'une affirmation dans une conversation.

---

## Modèle d'entrée (copier-coller)

```
## YYYY-MM-DD — Titre court de l'erreur

- **Symptôme** : ce qu'on observe (message, comportement).
- **Cause racine** : le vrai pourquoi (pas juste le symptôme).
- **Résolution** : ce qui a corrigé, précisément.
- **Comment ne plus la refaire** : la règle/réflexe à retenir.
```

---

## 2026-09-07 — Le tunnel de commande public est cassé, et personne ne l'a vu

**Symptôme** : aucune commande ne peut être passée depuis le site. `orders`,
`order_items` et `stock_reservations` sont à **0 ligne**.

**Cause** : dans `create_order_atomic`, la réservation de stock est faite AVANT
la création de la commande :

```
ligne 25  PERFORM public._store_reserve_line(store_id, product_id, qty, p_order_id, ...)
ligne 28  INSERT INTO orders (...)
```

`stock_reservations.order_id` référence `orders(id)` par une clé étrangère
**non différée** — vérifiée immédiatement. La réservation échoue donc toujours,
le bloc `EXCEPTION` de la fonction avale l'erreur et renvoie
`{success:false, error:"...violates foreign key constraint..."}`.

**Ce qui l'a rendu invisible** : la fonction ne lève pas, elle *retourne* un
échec. Aucune trace côté base, aucune alerte. Et `orders` à zéro se lisait
comme « boutique récente » plutôt que comme « rien ne passe » — d'autant qu'une
migration de purge existe (`20260824_002_purge_test_orders_before_launch`), ce
qui fournissait une explication plausible et fausse.

**Comment il a été trouvé** : en refusant un test creux. J'avais « vérifié » que
le checkout marchait en lisant le drapeau `SECURITY DEFINER` dans le catalogue —
ce qui ne prouve rien. Le user a demandé un vrai test. Passer une vraie commande
en tant que visiteur anonyme, dans une transaction annulée, a montré l'échec en
une seconde.

**Comment ne plus la refaire** : ne jamais conclure qu'un chemin fonctionne en
lisant sa configuration. Un chemin critique se teste en le parcourant. Et quand
une table centrale est vide, chercher pourquoi avant d'accepter la première
explication qui arrange.

**Correction vérifiée** (transaction annulée) : déplacer `INSERT INTO orders`
avant la boucle de réservation. Résultat : `{"success":true}`, 1 commande,
1 article, 1 réservation de stock.

---

## 2026-09-09 — RPC `market_reference_price` : 401 Unauthorized pour les utilisateurs anonymes (Smart Troc)

- **Symptôme** : dans la console navigateur lors de l'évaluation du Smart Troc : `POST https://...supabase.co/rest/v1/rpc/market_reference_price 401 (Unauthorized)` suivi de `[marketReference] lecture impossible : permission denied for function market_reference_price`.
- **Cause racine** : la migration initiale `20260825_001_market_used_and_reference_prices.sql` déclarait `REVOKE ALL ON FUNCTION public.market_reference_price(...) FROM anon` et uniquement `GRANT EXECUTE ... TO authenticated`. Or, les visiteurs du tunnel Smart Troc naviguent avec le rôle public `anon`. La fonction est pourtant `SECURITY DEFINER` et conçue spécifiquement pour exposer une médiane agrégée sans donner accès à la table privée `market_reference_prices`.
- **Résolution** : migration `20260909_002_grant_market_reference_price_anon.sql` appliquée : `GRANT EXECUTE ON FUNCTION public.market_reference_price(TEXT, TEXT, TEXT) TO anon;`. Test direct avec la clé publique validé (`error: null`).
- **Comment ne plus la refaire** : lorsqu'une fonction `SECURITY DEFINER` agrégée est créée pour être consommée par le front public (tunnel troc, boutique), s'assurer que `anon` possède le droit `EXECUTE` si les visiteurs non connectés doivent la consommer.




---

## 2026-10-19 — Fiches produits : traçabilité fournisseur publiée et specs clonées entre modèles

**Symptôme** : 85 fiches affichaient en boutique et dans le JSON-LD une spec « Source »
(« MFOUNDI MALL - IPHONE »…) ; des Galaxy Watch annonçaient un écran « OLED Retina » et la
compatibilité iOS ; un Galaxy Fit3 portait les specs d'une Watch4 ; une note interne
(« Source text had '515g'… ») et la promo d'un autre revendeur apparaissaient en description.

**Cause racine** : `products.specs` mélange données client et traçabilité d'import
(`utils/mfoundiCatalogParser.ts` pose `Source`), et chaque vue rendait le tableau brut. Les
fiches créées par copie d'une fiche voisine (ou générées) n'étaient relues par personne contre la
fiche constructeur.

**Résolution** : `utils/publicSpecs.ts` (`getPublicSpecs` / `isInternalSpec`) filtre les specs
internes et vides dans toutes les vues publiques (fiche desktop et mobile, JSON-LD, FAQ, résumé
carte, points forts), sans toucher aux données. Migration `20261019_005_fiches_produits_qualite` :
46 fiches corrigées depuis GSMArena / constructeurs, lignes d'origine sauvegardées dans
`archived_rows` (reason `audit fiches 19/10/2026`).

**Comment ne plus la refaire** : toute nouvelle vue publique de specs passe par
`getPublicSpecs` (test `tests/unit/publicSpecs.test.ts`) ; une spec de traçabilité ajoutée à
l'import s'ajoute à `INTERNAL_SPEC_LABELS`. Une fiche copiée d'une autre se vérifie spec par spec
contre la fiche constructeur avant publication.

## 2026-10-20 — Migration appliquée signalée « MODIFIÉ » après un rebase (fins de ligne CRLF)

**Symptôme** : juste après `db:apply` de `20261020_015_telegram_staff_hr.sql`, un `git pull --rebase`
a réécrit le fichier en CRLF (`core.autocrlf=true`). `db:status` l'a alors marqué « MODIFIÉ », et
un `db:apply` suivant l'aurait refusé, alors que son contenu Git n'avait pas changé. Les tests qui
lisaient le SQL avec `\n` en dur ont aussi échoué.

**Cause racine** : le checksum de `scripts/apply-migration.mjs` portait sur les octets bruts du
fichier, fins de ligne comprises, alors que ces fins de ligne dépendent du checkout.

**Résolution** : `sameChecksum()` compare la valeur enregistrée aux variantes brute, LF et CRLF.
L'enregistrement reste inchangé (SHA brut), donc les checksums existants restent valides. Les
tests de `tests/telegram-staff-hr.test.ts` normalisent `\r\n` avant de comparer.

**Comment ne plus la refaire** : un test qui lit un fichier source normalise les fins de ligne.
Un « MODIFIÉ » sur une migration qu'on n'a pas éditée se vérifie d'abord avec `git diff` : s'il est
vide, c'est un artefact de checkout et non une divergence.

## 2026-10-20 — Objectif hebdomadaire impossible à enregistrer depuis l'ERP

**Symptôme** : l'onglet Objectifs de l'ERP propose « Cette semaine », mais l'enregistrement échoue
avec « Paramètres invalides ». Seul le bot Telegram (écriture directe en service_role) pouvait
créer un objectif `weekly`.

**Cause racine** : `20260906_001_objectifs_hebdomadaires.sql` a ajouté `weekly` à la contrainte
`sales_targets_period_kind_check` et à `get_sales_targets_progress`, mais pas à la validation de
`upsert_sales_target` (`20260824_025`). Élargir un énum a laissé un de ses consommateurs en retard.

**Résolution** : `20261020_016_upsert_sales_target_weekly.sql` reprend le corps de prod et ajoute
`weekly` à la liste.

**Comment ne plus la refaire** : `tests/upsert-sales-target-weekly.test.ts` vérifie que chaque clé
de `TARGET_PERIOD_LABELS` est acceptée par la RPC. Pour élargir une valeur d'énum, chercher toutes
les fonctions qui la valident (`pg_get_functiondef ~ '<ancienne liste>'`) avant de déclarer fini.

## 2026-10-21 — Bot : « Ventes du jour » toujours vide, ventes comptoir non marquées payées

**Symptôme** : l'écran 📊 Ventes du jour du bot affichait 0 commande. Les ventes comptoir (ERP et
bot) étaient créées avec `payment_status = 'pending'`, alors que l'argent est reçu sur place : le
retour SAV (« commande livrée et payée uniquement ») les aurait refusées.

**Cause racine** : `screenSalesToday` interrogeait `orders.total_amount` / `orders.created_at`,
colonnes qui n'existent pas (les vraies sont `total` / `date`) ; l'erreur PostgREST était ignorée.
`complete_pos_sale_atomic` n'a jamais renseigné `payment_status`, resté au DEFAULT `'pending'`.

**Résolution** : requête sur `total` / `date` hors commandes annulées ou retournées ;
`20261021_001_pos_sale_paid.sql` crée les ventes livrées en `paid` avec `paid_at`. Aucune vente
POS existante en prod : pas de rattrapage.

**Comment ne plus la refaire** : `tests/telegram-staff-sale-migration.test.ts` vérifie les colonnes
lues par l'écran et le statut payé. Leçon : toute requête PostgREST écrite à la main se vérifie
contre `information_schema.columns` avant le commit.

## 2026-10-21 — Recherche Telegram exposée à la clé anon (near miss)

**Symptôme** : après `20261021_002`, `telegram_search_products_fuzzy` était exécutable par
PUBLIC, `anon` et `authenticated`, et `telegram_staff_product_lookup` par `authenticated` (ACL
vérifiée en prod).

**Cause racine** : la migration a fait un `GRANT … TO service_role, authenticated, anon` sans
`REVOKE … FROM PUBLIC` (Postgres accorde EXECUTE à PUBLIC par défaut), contrairement à la règle
des RPC du bot. Le contrôle « compte lié » repose sur un `telegram_user_id` non secret : il ne
protège rien hors du bot.

**Résolution** : `20261021_003_telegram_search_acl.sql` ramène les deux fonctions à `service_role`.

**Comment ne plus la refaire** : `tests/telegram-search-fuzzy.test.ts` vérifie le REVOKE/GRANT.
Toute RPC `telegram_*` : `REVOKE ALL … FROM PUBLIC, anon, authenticated` puis `GRANT … TO
service_role`, jamais `anon`.

## 2026-10-21 — Publication Telegram exécutable par anon (récidive, faille réelle)

**Symptôme** : après `20261021_008_telegram_product_direction_publish`, `telegram_staff_product_publish`,
`_reject` et `_pending_products_count` étaient exécutables par `anon` et `authenticated` (ACL vérifiée
en prod). Avec l'identifiant Telegram (non secret) d'un membre de la direction, n'importe qui pouvait
passer le prix d'un produit **déjà en ligne** à 500 FCFA. Le refus, lui, échouait toujours : il supprimait
dans `store_stock_movements` (table inexistante) et aurait effacé l'historique de stock.

**Cause racine** : même oubli que le near miss précédent (`GRANT … TO authenticated` sans `REVOKE … FROM
PUBLIC, anon`). La règle était écrite mais aucun contrôle ne couvrait les nouvelles migrations.
Le schéma (nom de table, FK sur `products`) n'avait pas été introspecté avant d'écrire le DELETE.

**Résolution** : `20261021_009_telegram_product_publish_acl.sql` (REVOKE, service_role seul ; publier
refuse un produit déjà publié) et `20261021_010_telegram_product_reject_traced.sql` (refus = sortie de
stock tracée par `_store_stock_delta` + `products.rejected_at`, aucun DELETE ; refusé si déjà vendu).

**Comment ne plus la refaire** : erreur répétée → contrôle automatique.
`tests/migrations-security-definer-acl.test.ts` échoue si une fonction `SECURITY DEFINER` d'une
migration ≥ `20261021` n'est pas révoquée de `PUBLIC, anon`, ou si un `GRANT … anon` n'est pas annulé
ensuite. Jamais de DELETE sur des tables de stock : on compense par un mouvement.

## 2026-10-27 — Migration R2 interrompue : `fetch failed` (TLS post-quantique, Node 24)

**Symptôme** : `migrate-cloudinary-to-r2.mjs --apply` réussit 3 lignes puis « relecture … impossible » en série ;
les relances échouent sur « Secret de stockage indisponible ». On a d'abord cru à une clé révoquée.

**Cause racine** : Node 24 (OpenSSL 3.5) envoie un ClientHello post-quantique (ML-KEM) que le réseau local
coupe (`ECONNRESET`, alors que TCP 443 passe). Même cause que le « TLS handshake timeout » du Supabase CLI (Go).
Le script masquait l'erreur réelle (message générique).

**Résolution** : `NODE_OPTIONS=--tls-max-v1.2` (ou courbe `X25519:P-256`) ; le script affiche désormais
`error.message` sur la relecture et la récupération du secret.

**Comment ne plus la refaire** : erreur réseau Node (`fetch failed`/`ECONNRESET`) → tester d'abord TLS avant de
soupçonner les clés ; les scripts ne remplacent jamais une erreur par un message générique.

## 2026-10-29 — Migration R2 : 2 images vivantes classées « mortes » (fiche HP Laptop 14s)

**Symptôme** : `migrate-cloudinary-to-r2.mjs` laisse 2 URL Cloudinary (`…-05.png`, `…-06.png`) en « dead » ;
la boutique les affiche cassées. On les croyait supprimées chez Cloudinary.

**Cause racine** : l'extension `.png` force Cloudinary à convertir l'original (JPEG) ; le PNG produit dépasse
10 Mo → 400 (`X-Cld-Error: File size too large`). L'URL sans extension (format stocké) répond 200.
Le script ne testait qu'une seule forme d'URL et ne lisait pas `X-Cld-Error`.

**Résolution** : `sourceCandidates()` essaie l'URL telle quelle puis sans extension (sondage et téléchargement).
Les 2 images migrées. Un sondage HEAD a aussi échoué une fois de façon transitoire : une relance suffit, les URL
« mortes » restent en base et sont retentées.

**Comment ne plus la refaire** : avant de déclarer une image Cloudinary morte, lire `X-Cld-Error` (`curl -I`) ;
400 ≠ 404 : 400 = transformation refusée, l'original existe.

## 2026-10-30 — Liens Smart Troc → boutique sans filtre (`?category=ordinateurs`)

**Symptôme** : depuis `/troc`, les raccourcis « Smartphones / PC / Tablettes / Accessoires » ouvrent la boutique
sans filtre de catégorie.

**Cause racine** : `TrocPage` construisait `/shop?category=…` alors que la boutique lit `cat`, et utilisait le slug
`ordinateurs` (la base et `CATEGORY_SLUGS.ORDINATEURS` utilisent `computer`). `AGENTS.md` documentait aussi
`ordinateurs`, ce qui a propagé l'erreur.

**Résolution** : liens passés à `/shop?cat=<slug>` avec `computer` ; `AGENTS.md` corrigé.

**Comment ne plus la refaire** : ne jamais écrire un slug de catégorie en dur — utiliser `CATEGORY_SLUGS`.
Les landings SEO (`content/seo/landingPages.ts`) le font, et `tests/unit/seoContentConfig.test.ts` vérifie
que leurs catégories existent.

## 2026-10-30 — JSON-LD produit : `brand` = UUID au lieu du nom de marque

**Symptôme** : audit SEO : le `brand` du schéma Product affiche un identifiant technique au lieu d'Apple/HP/Xiaomi.

**Cause racine** : `products.brand` contient l'UUID de `brands` ; la boutique ne chargeait pas la table `brands`
et `ProductPage` passait la valeur brute à `productJsonLd`.

**Résolution** : `App.fetchData` charge `brands` en parallèle (avant le signal prerender) et enrichit chaque
produit d'un `brandName` résolu (`attachBrandNames`) ; un UUID orphelin donne `undefined`, jamais l'UUID.

**Comment ne plus la refaire** : toute donnée publiée (JSON-LD, analytics) passe par un nom résolu ;
`tests/unit/productBrandName.test.ts` couvre UUID → nom, inférence par nom et UUID orphelin.

## 2026-10-30 — Prerender : landings figées en squelette (canonical vide)

**Symptôme** : `PRERENDER_REQUIRED=1` échoue sur `/categorie/*` (canonical="" puis FAQ sans liens produit) et sur
quelques fiches produit, de façon répétable en local.

**Cause racine** : le fetch complet du catalogue dépasse `PRERENDER_READY_TIMEOUT_MS` (20 s) depuis un réseau lent ;
`LandingPage` ne rendait rien d'autre qu'un squelette tant que `products` était vide.

**Résolution** : `LandingPage` rend texte, FAQ et SEO sans attendre le catalogue (seule la grille attend) ;
`waitForContentSeo` exige en plus des liens `/product/` sur les landings avant capture. Réseau lent :
`PRERENDER_READY_TIMEOUT_MS=60000 PRODUCT_SEO_TIMEOUT_MS=60000`.

**Comment ne plus la refaire** : une page de contenu ne conditionne jamais son SEO au chargement d'une donnée
annexe ; le prerender attend explicitement le contenu qu'il vérifie ensuite (`inspectLinkingAndContent`).

## 2026-10-30 — Corrections de specs : passe non idempotente (near miss)

**Symptôme** : après `--apply`, une 2e passe dry-run de `redmi-a5.json` voulait encore modifier une fiche.

**Cause racine** : `remove: ["Appareil Photo"]` et `set` `Appareil photo` ont la même clé normalisée ; le label était
retiré puis rajouté en fin de liste à chaque passe (données justes, ordre instable). Second écart : `products.id`
est `text`, le cast `uuid[]` faisait échouer le match par ids.

**Résolution** : `applySpecPatch` ne retire jamais un label réécrit par `set` ; match par `id::text = any($1::text[])`.

**Comment ne plus la refaire** : toute correction appliquée est suivie d'une 2e passe dry-run qui doit afficher
`0 produit(s) à corriger` (critère « second apply = zéro écriture »).

## 2026-10-30 — Prerender : accueil capturé sans SEO, échec non bloquant (near miss)

**Symptôme** : lors d'une passe locale `PRERENDER_REQUIRED=1`, `dist/index.html` sans meta description ;
la vérification signale l'erreur mais le script termine en code 0.

**Cause racine** : (1) `isPrerenderRequired` n'acceptait que `PRERENDER_REQUIRED=true` : la forme `=1`
(documentée dans la passation) rendait l'échec non bloquant. (2) L'accueil n'attendait que `prerender-ready`,
pas l'application du SEO par Helmet ; sous contention (première page, 3 onglets), la capture partait trop tôt.

**Résolution** : `PRERENDER_REQUIRED` accepte `1` et `true` ; `/` passe par `waitForContentSeo` (canonical attendu).

**Comment ne plus la refaire** : toute page dont le HTML est vérifié après coup doit être attendue sur ce même
critère avant capture ; les drapeaux booléens d'environnement passent par `isTruthy` (`1` ou `true`).

## 2026-10-31 — Écran « Une erreur est survenue » sous le footer (ErrorBoundary `fallback={null}`)

**Symptôme** : sur desktop, la page continue sous le footer ; DevTools montre un `div.min-h-[50vh]` (écran d'erreur par défaut) après le footer.

**Cause racine** : `MobileBottomNav` est enveloppée dans `<ErrorBoundary fallback={null}>` pour échouer en silence, mais `ErrorBoundary` testait `if (this.props.fallback)` : `null` est falsy → écran d'erreur par défaut rendu hors de `<main>`. Déclencheur observé : plantage de `MobileBottomNav` après un HMR de `App.tsx` en dev.

**Résolution** : test de présence `this.props.fallback !== undefined` ; test `tests/unit/errorBoundary.test.tsx` (`fallback={null}` → rendu vide).

**Comment ne plus la refaire** : une prop optionnelle dont `null` est une valeur légitime (ReactNode) se teste avec `!== undefined`, jamais par vérité.

## 2026-10-31 — Carte produit : seul le nom ouvre la fiche (lien étiré confiné)

**Symptôme** : sur les cartes `ProductCard` (shop, rayons, accueil), cliquer sur la photo ou le prix n'ouvre pas le produit ; seul le titre réagit.

**Cause racine** : le lien étiré (`after:absolute after:inset-0`) se positionne sur son bloc conteneur. Le `h3` parent portait `drop-shadow-md` (= `filter`), et un `filter` (comme `transform`, `backdrop-filter`, `will-change`) crée un bloc conteneur pour les descendants absolus : la zone cliquable était limitée au titre.

**Résolution** : ombre déplacée sur un `<span>` à l'intérieur du lien ; vérifié par `elementFromPoint` sur la zone image des cartes (desktop + mobile).

**Comment ne plus la refaire** : entre un lien `stretched` et la carte `relative`, aucun ancêtre avec `filter` / `drop-shadow` / `transform` / `backdrop-blur`. Appliquer les effets au texte, pas au conteneur du lien.

## 2026-10-31 — Commit bot embarquant les fichiers d'une autre session (near miss)

**Symptôme** : le commit `2fcdd00` (mode vente du bot Telegram), poussé sur `main`, contient aussi `VideoTeaser.tsx`, `GuidePage.tsx` et `LandingPage.tsx`, travail SEO d'une session parallèle.

**Cause racine** : `git add <mes fichiers>` puis `git commit` committe **tout l'index**. L'autre session avait déjà indexé ses fichiers ; `git status --short` ne distinguait pas « indexé » de « modifié » à la lecture rapide (colonne 1 vs 2), et `git diff --cached --stat` n'a été lu qu'après le commit.

**Résolution** : pas de réécriture de `main` (force push). Les 3 fichiers compilent et leurs imports se résolvent (bundle esbuild) ; la session SEO est prévenue que son travail est déjà poussé.

**Comment ne plus la refaire** : avec une session parallèle, committer par chemins explicites : `git commit -m … -- <fichiers>` (ignore le reste de l'index), puis vérifier `git show --stat HEAD` **avant** `git push`.

## 2026-10-31 — Deux sessions d'agent dans le même dépôt : un commit embarque les fichiers de l'autre (near miss)

**Symptôme** : le commit `2fcdd00` « feat(telegram): mode vente… » contient aussi `components/content/VideoTeaser.tsx`, `pages/GuidePage.tsx`, `pages/LandingPage.tsx` (encart vidéo SEO), puis il est poussé, ce qui déploie en prod un travail que l'autre session n'avait pas encore validé. Côté SEO, `git add` échoue sur `index.lock: File exists`.

**Cause racine** : deux sessions (bot de vente, boutique SEO) partagent le **même arbre de travail et le même index git**. Les fichiers indexés par l'une sont commités par le `git commit` de l'autre, qui ne relit pas `git diff --cached`.

**Résolution** : le code embarqué était complet et testé (tsc, vitest, Playwright) ; historique poussé non réécrit. Le test oublié a été commité à part.

**Comment ne plus la refaire** : une session parallèle = un `git worktree` (ou une branche) à elle. À défaut : `git commit -- <chemins>` (ne commite que ces chemins) et relire `git diff --cached --stat` avant tout commit ; un `index.lock` présent signale une autre session active.

## 2026-11-02 — WhatsApp : commandes, paiements, bons troc et clôtures refusés en 400 par Trigenys Notify (récidive)

**Symptôme** : le rappel `debt_overdue` n'allait que sur Telegram. En vérifiant `notification_deliveries` (14 j, lecture seule), `order_created`, `store_cash_report` et `voucher_expiring` restaient en attente sur le canal `whatsapp_waha` avec `last_error = notify_http_400`. Ils n'ont **jamais** atteint le groupe WhatsApp, alors que `NOTIFICATIONS.md` les annonçait « ✅ Livré ».

**Cause racine** : le contrat est en deux parties. Xeption déclare `WAHA_DEFAULT_EVENT_TYPES` + `NOTIFY_EVENT_ALIASES` (`_shared/staffNotifyChannels/waha.ts`) ; Trigenys Notify n'accepte que son `ALLOWED_TYPES` (`src/core/dispatch.ts`), qui ne contenait que les 5 types d'origine (`EVENT_NOT_ALLOWED` → 400). Les tests de Xeption vérifiaient l'enveloppe produite, pas son acceptation par le récepteur. Récidive de l'entrée du 2026-10-23 (clôture de caisse), corrigée côté Xeption seulement.

**Résolution** : PR Trigenys/trigenys-notify#59 (5 types acceptés, modèles et faits bornés) + alias `debt_overdue → finance.debt_overdue` et faits agrégés (boutique, nombre, reste à encaisser) côté Xeption.

**Comment ne plus la refaire** : test miroir `every default type is accepted by Trigenys Notify` (`tests/waha-notify-channel.test.ts`). Ajouter un alias sans l'ajouter à la liste miroir fait échouer la CI, ce qui oblige à ouvrir la PR côté Notify. Après tout ajout de type WhatsApp, contrôler `notification_deliveries.last_error` du canal `whatsapp_waha` au premier envoi réel.

## 2026-11-07 — Accueil mobile : LCP à 6,5–7 s, toutes les images du carrousel en priorité haute

**Symptôme** : mesure Playwright (Pixel 7, 4G lente émulée, CPU ×4) sur la production : LCP 6,5–7,1 s sur `/hero-phones-clean.png`, au-delà du seuil Google de 2,5 s.

**Cause racine** : dans `HeroMobileCarousel`, `loading` et `priority` dépendaient de `index` (le slide **actif**, 0 au chargement) au lieu de `i` (la **position** du slide). Les 9 images produit partaient donc toutes en `eager` + `fetchpriority=high` et se disputaient la bande passante avec l'image LCP. L'image du hero (PNG de 115 Ko) n'avait pas non plus de priorité.

**Résolution** : `i <= 1 ? 'eager' : 'lazy'` et `priority={i === 0}` ; hero en WebP (6 Ko) avec `fetchpriority="high"` sur le premier slide de `MobileHeroBanner`. Mesure sur le build local : LCP 1,9–2,2 s.

**Comment ne plus la refaire** : dans une liste rendue, une priorité de chargement se décide sur l'indice de la boucle, jamais sur un état. Après tout changement de hero, relancer la mesure LCP mobile (script Playwright avec throttling) avant de pousser.

## 2026-11-07 — /troc : deux `<h1>` prérendus (variante mobile et desktop)

**Symptôme** : `dist/troc/index.html` contenait deux `<h1>` (`MobileTrocView` + `TrocPage`), alors que le correctif H1 unique de `7199de4` ne couvrait que l'accueil et la fiche produit.

**Cause racine** : les variantes mobile et desktop sont toutes deux dans le DOM (masquées en CSS) et chacune déclarait son propre `<h1>`. Le prérendu ne contrôlait le nombre de H1 sur aucune page.

**Résolution** : la variante mobile passe en `role="heading" aria-level={1}`, convention de `HeroWelcomeSlide`.

**Comment ne plus la refaire** : `scripts/lib/seoChecks.mjs` (`checkSingleH1`) fait échouer le build Vercel si une page statique, une route de contenu ou une fiche produit n'a pas exactement un `<h1>`. Le contrôle couvre aussi l'Offer du JSON-LD Product et `llms.txt`.
## 2026-11-09 — `parseAmount` lisait « 243,000 » comme 243 (virgule = décimale)

**Symptôme** : lors de la reprise des rapports de caisse WhatsApp (`scripts/import-whatsapp-cash-reports.mjs`), des soldes « 243,000 FCFA » ressortaient à 243 et déclenchaient des `balance_mismatch` massifs. Le même helper sert au bot Telegram (`_shared/telegramCashReport.ts`) : une saisie « 98,000 » y était aussi comptée 98.

**Cause racine** : `parseAmount` traitait toute virgule comme séparateur décimal. En XAF il n'y a pas de centimes : une virgule suivie d'exactement trois chiffres est un séparateur de milliers (usage anglophone courant dans les rapports).

**Résolution** : dans la branche sans multiplicateur, la virgule suivie de trois chiffres est retirée avant la conversion ; « 2,5k » et « 12,5 » restent décimaux. Test de non-régression : `tests/whatsapp-cash-import.test.ts` (« parseAmount (shared with the bot) »). `telegram-bot-entry` doit être redéployé pour que le bot en bénéficie.

**Comment ne plus la refaire** : tout helper de parsing de montant a un test paramétré sur les formats réellement vus dans les données (« 150.000 », « 243,000 », « 98,000f », « 2,5k », « 1.5m ») avant d'être branché sur un flux métier ; un contrôle de cohérence (ouverture + entrées − sorties = clôture) sur un échantillon réel révèle ce genre d'erreur avant la mise en base.

## 2026-11-09 — Regex « rien à déclarer » trop large : « 17 000F » pris pour zéro (near miss)

**Symptôme** : après ajout de `0 F` aux lignes « sans entrée », le dry-run a vu `balance_mismatch` passer de 151 à 205 : les lignes dont le montant finit par « 000F » (« 17 000F », « 90.000f ») étaient ignorées.

**Cause racine** : motif `0+\s*f?$` sans ancre sur le début du nombre : « 000F » matche la fin de « 17 000F ».

**Résolution** : zéro reconnu seulement après `:`/`=` ou en début de ligne (`[:=]\s*0+…$`). Tests synthétiques « Total sortie : 17 000F » / « Entrée totale = 0 F » dans `tests/whatsapp-cash-import.test.ts`.

**Comment ne plus la refaire** : un dry-run avec compteurs d'avertissements avant/après chaque retouche de regex (ici le saut de 151 → 205 a tout de suite trahi la régression) ; ne jamais fusionner une retouche de parseur qui augmente un compteur d'incohérence sans l'expliquer.

## 2026-11-09 — Import WhatsApp `--apply` : `ReferenceError: Cannot access 'UPSERT_SQL' before initialization`

- **Symptôme** : le dry-run passe, le premier `--apply` plante au premier upsert (`scripts/import-whatsapp-cash-reports.mjs`).
- **Cause racine** : script en module ESM avec un flux principal en `await` au niveau module, placé *avant*
  la déclaration `const UPSERT_SQL`. Les fonctions sont hissées, pas les `const` : la constante était encore
  en zone morte temporelle quand `upsertReports` l'a lue. Le dry-run ne la touche jamais, d'où un bug
  invisible tant qu'on n'écrit pas.
- **Résolution** : constante déplacée avant le flux principal, avec un commentaire sur le pourquoi.
- **Prévention** : dans un script à flux module-level, déclarer toutes les constantes avant le premier `await`
  (ou envelopper le flux dans `main()` appelé en fin de fichier). Le chemin `--apply` doit être exercé au
  moins une fois hors prod (test avec client mocké) avant livraison : un dry-run vert ne couvre pas l'upsert.

## 2026-11-09 — Import WhatsApp : numéros de modèle lus comme des millions (« Ryzen 5 100 000 »)

- **Symptôme** : 19 jours avec des entrées > 5 M XAF dans `store_cash_reports` (jusqu'à 840 M le 05/07),
  tous signalés `inflow_total_mismatch` par l'import.
- **Cause racine** : `TRAILING_AMOUNT` accepte des groupes de milliers séparés par des espaces ; le numéro
  de modèle qui précède le prix (« Ryzen **5** 100 000 », « Elitebook **840** 200 000 », « iPhone **13**
  170 000 ») forme avec lui un nombre syntaxiquement valide. Le total déclaré de la section était lu
  correctement mais n'était utilisé que pour avertir, jamais pour corriger.
- **Résolution** : `extractTrailingAmount` renvoie aussi les relectures possibles (groupe de tête rendu au
  libellé) ; `reconcileItemsWithDeclaredTotal` les applique quand la somme des lignes ne retombe pas sur le
  total déclaré (égalité exacte d'abord, puis ligne impossible seule au-dessus du total). Avertissement
  `inflow_items_reread` / `outflow_items_reread` quand une relecture a eu lieu. Résultat : 0 ligne > 2 M,
  `inflow_total_mismatch` 66 → 30 ; relance `--apply` = upsert des seules lignes changées.
- **Prévention vérifiable** : tests `reconcileItemsWithDeclaredTotal` (relectures, réconciliation,
  no-op sans total déclaré) ; `npm run cash:summary` liste les jours > `--max-day` (5 M par défaut) après
  tout import. Leçon : un total déclaré par l'auteur est une **contrainte** à exploiter pour désambiguïser,
  pas seulement un contrôle à posteriori.

## 2026-11-09 — WhatsApp « Nouvelle commande » illisible : seulement « Livraison : delivery »

**Symptôme** : une vraie commande web (ORD-3MR8-G6XF, 90 000 FCFA, Yaoundé) est arrivée dans le groupe staff sous la forme « 🛒 Nouvelle commande / Livraison : delivery / lien ». Il manquait le client, son téléphone, son e-mail, le produit, la quantité, le prix et le paiement.

**Cause racine** : (1) par conception, aucune donnée client ne sortait de Xeption ; (2) le producteur reconstruisait les faits en analysant le texte affiché du trigger `notify_order_created`. Or `to_char(total,'FM999G999G999')` rend `90,000` sous `lc_numeric = en_US` (refusé par la regex du montant), et la ville `Yaoundé (Centre), Nsimeyong` contient parenthèses et virgule (refusée par la regex lettres seules). Seul `delivery` passait.

**Résolution** : dérogation documentée, limitée à `order_created` (Trigenys Notify ADR-002). `notify-staff` relit la ligne `orders` en un lot (`withOrderSnapshots`) et `staffNotifyOrder.ts` envoie un instantané typé : client, téléphone au format +237, e-mail, articles (≤ 10 lignes, nom ≤ 80 car.), total, paiement, mode et adresse de livraison. Repli sur le message : montant avec virgule et ville avant la virgule acceptés.

**Comment ne plus la refaire** : tests `tests/waha-notify-channel.test.ts` (instantané complet, champs invalides écartés, retrait boutique sans adresse, corps ≤ 4000 octets avec 30 articles, repli `90,000 FCFA`) et tests de rendu côté Notify. Leçon : un producteur envoie des valeurs typées lues à la source, pas un texte d'affichage ré-analysé ; un formatage dépendant de la locale de la base n'est jamais un contrat.

## 2026-11-09 — Fiche commande admin : produit illisible sur téléphone

**Symptôme** : sur mobile, le boss ne parvenait pas à faire défiler la fiche de la commande ORD-3MR8-G6XF pour voir le produit. Le nom de l'article était tronqué dans le tableau.

**Cause racine** : `OrderDetailModal` affichait les articles dans un tableau `min-w-[320px]` placé dans un conteneur `overflow-x-auto`, lui-même dans un corps à défilement vertical. Sur un écran étroit, le geste tactile était capté par le défilement horizontal du tableau, et les colonnes écrasaient le nom.

**Résolution** : sous `sm`, les articles s'affichent en cartes empilées (image, nom complet avec `break-words`, catégorie, `quantité × prix unitaire`, sous-total). Il n'y a donc plus de défilement horizontal. Le tableau est conservé à partir de `sm`.

**Comment ne plus la refaire** : test `tests/components/OrderDetailModal.test.tsx` (cartes mobiles, aucun tableau dans la liste mobile, tableau réservé à `sm`) ; contrôle Playwright à 390 px (aucun débordement horizontal). Leçon : dans l'admin, pas de tableau à défilement horizontal imbriqué dans une zone à défilement vertical sur mobile ; passer en cartes.

## 2026-11-09 — Lien « Voir les commandes » des alertes : n'ouvre pas la commande

**Symptôme** : le lien des alertes WhatsApp/Telegram « Nouvelle commande » ouvrait `/admin/orders` (la liste), pas la fiche de la commande signalée.

**Cause racine** : double. (1) `notificationLink` (`supabase/functions/_shared/staffNotify.ts`) ne construit `/admin/<onglet>/<id>` que pour les onglets de `ITEM_LINK_LABELS` ; `orders` n'y figurait pas, l'id était donc ignoré. (2) `OrdersTab` ne consommait pas l'id de lien profond (`deepLinkId`) fourni par `AdminPanel`, contrairement à `TrocTab`/inventaire.

**Résolution** : `orders: 'Ouvrir la commande'` ajouté à `ITEM_LINK_LABELS` ; `OrdersTab` reçoit `focusRequestId`/`onFocusHandled` (même contrat que `TrocTab`), ouvre la fiche ciblée, ou affiche « Commande introuvable », puis l'URL revient à `/admin/orders`. Les alertes déjà envoyées gardent l'ancien lien.

**Comment ne plus la refaire** : `tests/components/OrdersTab.deeplink.test.tsx` (URL avec id, ouverture de la fiche, id inconnu) et `tests/order-paid-notification.test.ts` (actionUrl). Leçon : ajouter un onglet à `ITEM_LINK_LABELS` exige que l'onglet consomme `focusRequestId`, et inversement ; tester les deux bouts du lien.

## 2026-11-09 — `troc_stale` jamais relayé sur WhatsApp, sans que personne ne le voie

**Symptôme** : en préparant le suivi de commande (événements `order_*`), constat que `troc_stale` (relance troc 48 h, Lot 1) figure dans `DEFAULT_STAFF_EVENT_TYPES` mais n'a aucun alias dans `NOTIFY_EVENT_ALIASES` : il n'a jamais atteint le groupe WhatsApp, et rien ne le signalait.

**Cause racine** : trois listes à tenir alignées à la main (`DEFAULT_STAFF_EVENT_TYPES`, `NOTIFY_EVENT_ALIASES`/`WAHA_DEFAULT_EVENT_TYPES`, `ALLOWED_TYPES` de Trigenys Notify) ; un type absent d'une liste est ignoré en silence. Classification : near miss, défaut de contrat entre producteur et canal.

**Résolution** : `WAHA_EXCLUDED_EVENT_TYPES` (`supabase/functions/_shared/staffNotifyChannels/waha.ts`) liste les types volontairement non relayés, avec leur raison (`troc_stale` : pas encore accepté par Trigenys Notify). Les 4 nouveaux types `order_delivered`, `order_cancelled`, `order_unreachable`, `order_stale` sont aliasés des deux côtés (PR Notify liée).

**Comment ne plus la refaire** : test d'alignement dans `tests/waha-notify-channel.test.ts` : chaque type de `DEFAULT_STAFF_EVENT_TYPES` est soit aliasé, soit exclu explicitement (jamais les deux) ; chaque alias figure dans le miroir `NOTIFY_ALLOWED_TYPES`. Leçon : une liste d'exclusion explicite et testée vaut mieux qu'une absence silencieuse.

## 2026-11-10 — Bilan Telegram : dettes de test affichées, dettes réelles ignorées

- **Symptôme** : la ligne « Dettes en cours » du bilan journalier montrait les 3 dettes de test saisies via le bot
  sur le siège, alors que 35 dettes réelles venaient d'être importées depuis les rapports WhatsApp.
- **Cause racine** : deux sources pour une même notion. `notify_daily_digest` lisait `store_debts` (bot) ; l'import
  WhatsApp écrit dans `store_cash_reports.debts_snapshot`. Le digest a été conçu avant l'import, sans revoir la
  source quand une seconde est apparue.
- **Résolution** : purge des 3 lignes de test (autorisation Anjl) + migration `20261110_001` : `store_debts`
  prime, sinon repli sur le `debts_snapshot` du dernier rapport, date du rapport affichée.
- **Prévention** : tout nouvel import ou nouvelle table qui porte une notion déjà notifiée (dettes, caisse, ventes)
  → relire `docs/engineering/NOTIFICATIONS.md` et lister les fonctions SQL qui lisent l'ancienne source
  (`grep -l "<table>" supabase/migrations/*.sql`) ; tests de contenu sur la migration de repli.

## 2026-11-11 — Préfixe de migration 20261111_003 attribué deux fois

- **Symptôme** : deux fichiers `20261111_003_*` appliqués en prod le même jour, l'un sur `main`
  (`store_names_official_points`), l'autre sur la branche de la PR 52 (`daily_digest_cash_movements_and_gap`).
  Même incident déjà vu le matin avec `20261111_001`.
- **Cause racine** : plusieurs sessions parallèles choisissent leur numéro en listant seulement leur propre
  worktree ; une migration non encore fusionnée dans `main` est invisible pour les autres branches.
- **Résolution** : aucune modification. `schema_migrations` enregistre le nom de fichier complet, les deux
  versions sont distinctes et le suivi reste correct. Renommer un fichier appliqué le ferait passer pour
  « en attente » : les fichiers restent figés.
- **Prévention** : avant de choisir `NNN`, lister les préfixes du jour en prod (`npm run db:status`) et sur
  toutes les branches distantes (`git ls-tree --name-only origin/<branche> supabase/migrations/`), puis prendre
  le maximum + 1. En session parallèle, réserver le numéro dans la note partagée avant d'écrire le fichier.

## 2026-11-11 — verify-erp-step2 signalait un stock incohérent qui ne l'était pas

- **Symptôme** : « store_stock incohérent » sur 4 produits (stock 6/9/9/5 contre quantity 7/10/10/6), avant et après
  la fusion du magasin `siege` dans MF1092.
- **Cause racine** : le script comparait `products.stock` à la `quantity` brute du seul magasin par défaut, alors que
  `trg_sync_product_stock_from_stores` écrit Σ(quantity − reserved) sur tous les magasins. Le contrôle datait d'avant
  les réservations et le multi-magasin.
- **Résolution** : le contrôle reproduit la formule du trigger (somme tous magasins, disponible plancher 0).
- **Prévention** : un script de vérification qui recalcule une valeur dérivée doit reprendre la formule de l'objet qui
  la maintient (trigger, RPC) ; au moindre changement de cette formule, `grep` les scripts `verify-*` qui la recopient.

## 2026-11-14 — Troc : « Impossible d'uploader l'image sur Cloudinary. Vérifiez le preset. » chez un client

- **Symptôme** : un client (Galaxy S20 FE) bloqué à l'étape photos du troc avec un message parlant de « preset ».
- **Cause racine** : deux défauts superposés.
  1. Le compte Cloudinary `dli0kdkg9` a été désactivé pour dépassement de quota : les envois renvoient
     `cloud_name is disabled` et les images déjà hébergées répondent en 401.
  2. Les photos de troc partaient vers Trigenys Storage avec Cloudinary en secours. Quand l'étape Trigenys échouait
     dans le navigateur (aucune trace côté serveur dans `ai_usage_quota`), le secours échouait à son tour et son
     message générique masquait la vraie cause.
  Les 4 photos étaient en outre décodées en parallèle en pleine résolution, ce qui est lourd pour un mobile.
- **Résolution** : Cloudinary est retiré de tous les envois (troc, produits, packs). Les photos sont envoyées une par
  une ; si `createImageBitmap` échoue, le décodage passe par `<img>`. Chaque échec porte un code d'étape (`decode`,
  `webp`, `too_large`, `rate_limited`, `authorization`, `network`, `upload`) affiché au client avec le numéro de
  la photo. Les erreurs d'envoi de l'admin s'affichent aussi (notifyError), au lieu d'être avalées.
- **Prévention** : `tests/unit/uploadTrocPhotos.test.ts` (envoi séquentiel, aucun appel Cloudinary, codes d'erreur).
  Règle : un repli ne doit jamais remplacer le message d'échec du chemin principal ; il faut journaliser la cause
  première et l'afficher.

## 2026-11-14 — Images restées sur Cloudinary malgré la migration vers R2

- **Symptôme** : après la désactivation du compte Cloudinary, des images produits, une annonce de troc, des commandes,
  le logo du site, la vidéo de fond et le son des notifications staff ne s'affichaient plus (401).
- **Cause racine** : deux défauts.
  1. Lors du passage de `scripts/migrate-cloudinary-to-r2.mjs` du 2026-10-27, les fichiers ont bien été copiés sur R2
     (table de correspondance enregistrée), mais les écritures en base ont échoué (TLS). Au passage suivant, le filtre
     de lignes écartait les URL déjà présentes dans la table : ces lignes n'ont jamais été repointées.
     `marketplace_listings.photo_urls` et `orders.items` n'étaient pas couverts par le script.
  2. Le logo, la vidéo de fond et le son étaient codés en dur avec des URL Cloudinary, hors de toute migration.
- **Résolution** : le script sélectionne toute ligne contenant encore une URL Cloudinary et compte à part les lignes
  à simplement repointer (`repointOnly`). Les portées `listings` et `orders` sont ajoutées (JSON parcouru
  récursivement). En prod : 24 produits, 1 annonce et 7 commandes repointés ; le second passage n'a rien écrit.
  Les ressources de marque sont servies depuis `public/` (`constants/brandAssets.ts`). La vidéo de fond est retirée,
  car aucune copie n'existe.
- **Prévention** : un script de migration doit sélectionner sur l'état de la cible (« encore une URL source ? ») et
  non sur l'état de sa propre progression ; un second passage convergé doit indiquer 0 écriture. Les ressources de
  marque ne dépendent d'aucun fournisseur média externe : `git grep res.cloudinary.com` hors `scripts/`, `data/` et
  `tests/` doit rester vide.
- **Reste** : 14 vidéos produits et 1 vidéo de commande Cloudinary n'ont aucune copie (décision métier en attente).

## 2026-11-14 — Alertes « Commande sans suivi » inexploitables sur Telegram

- **Symptôme** : dans le groupe Telegram, les relances de commande montraient seulement le numéro, le montant et
  l'ancienneté. Le staff ne savait ni qui appeler, ni quoi livrer, ni où.
- **Cause racine** : la fiche de commande (client, articles, livraison) n'était chargée que pour `order_created`, et
  seulement pour le canal WhatsApp. Les événements de suivi ajoutés le 2026-11-10 n'en ont jamais bénéficié, et
  Telegram ne l'affichait pour aucun événement.
- **Résolution** : `withOrderSnapshots` charge la fiche pour tous les événements de commande
  (`ORDER_SNAPSHOT_EVENT_TYPES`), sur tous les canaux. Telegram affiche client et téléphone, articles, livraison et
  paiement (`orderDetailLines`). Vers Trigenys Notify, la règle ADR-002 reste inchangée : données client pour
  `order_created` seulement.
- **Prévention** : `tests/waha-notify-channel.test.ts` vérifie la fiche sur une relance, le rendu Telegram et
  l'absence de données client vers Notify. Règle : un nouveau type d'alerte doit dire ce que le staff doit faire et
  avec quelles informations, avant d'être relayé.

## 2026-11-14 — `mark_order_cash_paid` exécutable par `anon` sans garde staff

- **Symptôme** : découvert en réutilisant la RPC pour les boutons Telegram. N'importe quel visiteur, avec la clé
  publique, pouvait passer une commande en « payée (espèces) » et consommer son stock.
- **Cause racine** : la revue des droits du 2026-08-23 (`20260823_023`) classait la fonction en « ERP staff »
  (garde staff et `REVOKE PUBLIC, anon`). Le correctif `20260910_004` l'a supprimée puis recréée avec une nouvelle
  signature `(text, text)`, sans garde, et avec `GRANT … TO anon`. Les droits posés sur l'ancienne signature ne se
  reportent pas sur la nouvelle.
- **Classification** : régression de sécurité (droits). Aucun abus constaté.
- **Résolution** : `20261114_003` rétablit la garde staff (email du JWT présent dans `staff`), retire EXECUTE à
  `PUBLIC` et `anon` et le garde pour `authenticated` et `service_role`. Le reste du corps est inchangé.
- **Prévention** : `tests/telegram-order-actions.test.ts` vérifie la garde et le `REVOKE`. Règle : toute migration
  qui fait `DROP FUNCTION` puis `CREATE`, ou qui change une signature, doit reprendre les `REVOKE`/`GRANT` de la classe
  de la fonction (`20260823_023`) et ne jamais accorder EXECUTE à `anon` sans justification écrite.

## 2026-11-16 — Rapports caisse WhatsApp : +1 F sur le total quand un numéro de modèle est coupé sur deux lignes

- **Symptôme** : écart de 1 F sur `total_inflow` de deux rapports Olembé (12/11 et 13/11). Le staff a coupé
  « iphone 17 PM » en deux lignes : « * Avance copie iphone 1 » puis « 7 PM= 55 000F ». Le parseur créait deux
  entrées : « Avance copie iphone » = 1 F et « 7 PM » = 55 000 F.
- **Cause racine** : `parseCashReportText` lit ligne par ligne ; un nombre en fin de ligne est toujours pris pour un
  montant, même d'un ou deux chiffres (jamais un montant en XAF).
- **Classification** : bug fonctionnel (robustesse de saisie). Rapprochement déclaré/calculé non alerté car le total
  déclaré incluait les 55 000 F et l'écart de 1 F restait sous le seuil.
- **Résolution** : `mergeSplitLines()` (`parser.ts`) recolle une ligne sans « : » ni « = », finissant par un nombre
  d'au plus `SPLIT_TAIL_MAX_DIGITS` (2) chiffres, avec la ligne suivante dont le premier caractère visible est un
  chiffre. Appliqué en tête de `parseCashReportText`, donc webhook live et import d'export en bénéficient.
- **Prévention** : tests `mergeSplitLines` (cas recollés et cas légitimes laissés intacts) et scénario complet dans
  `tests/whatsapp-cash-import.test.ts`. Règle : un nombre de 1–2 chiffres en fin de libellé n'est pas un montant.

## 2026-11-17 — Offre de reprise supérieure au prix de vente boutique

- **Symptôme** : le boss signale le bon `#BON-1794932672` : un Pixel 8 Pro estimé 275 000 – 330 000 FCFA à la
  revente, crédit 365 000, alors que la boutique vend ce modèle entre 205 000 et 280 000.
- **Cause racine** : modèle absent de `trade_in_models`, donc prix de base tiré de `market-price-intel` (prix neuf
  estimé). Rien ne comparait l'offre au prix de vente du même modèle chez Xeption.
- **Classification** : défaut de règle métier (garde-fou manquant), impact financier potentiel. Dossier en attente,
  non racheté.
- **Résolution** : plafond `SHOP_PRICE_OFFER_CAP_RATIO` (0,7) du prix boutique le plus bas du même modèle, client et
  serveur (ADR-004).
- **Prévention** : `tests/shop-price-cap.test.ts` (correspondance exacte du modèle, plafond, non-régression sans prix
  boutique, parité des copies Vite/Deno). Règle : toute source de prix externe doit être bornée par nos propres prix
  de vente avant d'engager une offre.
## 2026-11-17 — Refus d'un dossier troc impossible depuis l'ERP (RLS sur l'historique)

- **Symptôme** : « Action impossible — new row violates row-level security policy for table
  "trade_in_status_history" » au clic sur « Refuser l'échange » (Dossiers troc).
- **Cause racine** : `trg_log_trade_in_status` appelle `log_trade_in_status_change()`, créée sans `SECURITY DEFINER`
  (`20260923_005`). Elle s'exécute donc avec les droits du staff `authenticated`, alors que la table d'historique n'a
  qu'une policy SELECT (« écriture uniquement via trigger »). L'INSERT est rejeté et annule le changement de statut.
- **Classification** : défaut de droits (fonction de trigger sur table fermée). Bloque toute transition de statut
  faite directement par le staff.
- **Résolution** : `20261117_001` repasse la fonction en `SECURITY DEFINER` avec `search_path` figé et retire
  `EXECUTE` à `PUBLIC`, `anon`, `authenticated`. Aucune policy d'écriture ajoutée.
- **Prévention** : `tests/troc-status-history-definer.test.ts`. Règle : un trigger qui écrit dans une table sans
  policy d'écriture doit être `SECURITY DEFINER` ; le tester avec un compte staff, pas avec `service_role`.

## 2026-11-18 — Produit « Sur commande » refusé au paiement

- **Symptôme** : la vitrine affiche « Sur commande » pour un produit à stock 0 et laisse l'ajouter au panier ; le
  client remplit tout le tunnel puis reçoit « Stock insuffisant pour cette commande ». Le panier pouvait aussi
  dépasser le stock disponible.
- **Cause racine** : deux règles divergentes. L'affichage (`productSeo`, fiches) présente le stock 0 comme
  commandable ; `create_order_atomic` refuse toute ligne au-delà du stock. Aucune garde côté client hors admin.
- **Classification** : incohérence entre l'interface et la base (contrat implicite non partagé). Vente perdue en fin
  de tunnel, pas d'impact sur les données.
- **Résolution** : `utils/cartAvailability.ts` (`isOrderableOnline`, `decideAddToCart`) appliqué dans `addToCart` et
  `updateQuantity` (`App.tsx`). Hors stock : ouverture WhatsApp avec `buildOnRequestOrderMessage`, pas d'ajout au
  panier. Boutons relibellés « Commander sur demande » (carte, fiche desktop et mobile).
- **Prévention** : `tests/cart-availability.test.ts`. Règle : un statut affiché au client (« Sur commande »,
  « Disponible ») doit dériver de la même fonction que la garde serveur, jamais d'une condition recopiée.

## 2026-11-23 — Photos du troc refusées sur iPhone (« code webp »)

- **Symptôme** : à l'étape « Prends 4 photos », les 4 photos passent en « Réessayer » avec « votre navigateur n'a pas
  pu préparer la photo. Essayez avec Chrome. (code webp) ». Le conseil était faux : sur iPhone, Chrome utilise WebKit.
- **Cause racine** : `services/uploadService.ts` convertit chaque photo avec `canvas.toBlob(..., 'image/webp')`.
  Safari (et tout navigateur iOS) ne sait pas encoder le WebP : il renvoie du PNG, refusé par notre garde. Trigenys
  Storage n'accepte que le WebP (autorisation, en-tête, octets magiques).
- **Classification** : dépendance à une capacité navigateur non universelle, jamais testée sur iOS. Parcours troc
  bloqué pour tous les clients iPhone.
- **Résolution** : repli sur l'encodeur WASM `@jsquash/webp` (libwebp de Squoosh), chargé à la demande seulement
  quand `toBlob` ne renvoie pas de WebP. Le contrat de stockage (WebP seul) ne change pas : aucun redéploiement de
  la fonction ni du Worker. Message client corrigé (plus de « Essayez avec Chrome »).
- **Prévention** : `tests/unit/uploadTrocPhotos.test.ts` simule le cas Safari (PNG → WASM → envoi WebP), l'échec du
  repli et l'absence de conseil « Chrome ». Règle : toute API navigateur de média (encodage, codecs, capture) doit
  avoir un chemin vérifié pour WebKit iOS avant mise en prod.

## 2026-11-24 — Photos refusées sur Android : type de fichier vide, HEIC illisible

- **Symptôme** (relevé à la revue, pas de signalement client) : une photo choisie depuis Google Drive ou un
  gestionnaire de fichiers Android est refusée en « format non pris en charge » ; une photo Samsung HEIC échoue
  en « code decode » avec le conseil de réessayer, sans issue.
- **Cause racine** : le filtre `file.type.startsWith('image/')`, recopié en trois endroits, suppose un type MIME
  toujours renseigné. Certains sélecteurs le laissent vide ou mettent `application/octet-stream`. Chrome Android
  ne sait pas décoder le HEIC.
- **Classification** : capacité navigateur supposée universelle (même famille que l'entrée « code webp » du 23/11).
- **Résolution** : `utils/imageFile.ts` (`isImageFile` : repli sur l'extension, `isHeicFile`) utilisé par
  `uploadService`, `TrocChatFlow` et `compressImageForAi`. Nouveau code `heic` avec un message qui dit quoi faire.
- **Prévention** : `tests/unit/imageFile.test.ts` et deux cas dans `tests/unit/uploadTrocPhotos.test.ts`. Règle :
  ne jamais filtrer un fichier sur `file.type` seul ; passer par `isImageFile`.

## 2026-11-24 — Troc à « 0 / 100 » faute de prix : collecte d'occasion morte depuis le 14/09

- **Symptôme** : un dossier Galaxy S20 FE 5G sort à « 0 / 100 », grade refus, alors que l'appareil est courant
  sur le marché camerounais. Le staff lit un appareil en ruine.
- **Cause racine** (cumul) :
  1. le workflow hebdomadaire `render-market-sources.yml` échoue depuis le 14/09 sur `npm ci` : Node 20 / npm 10
     relit mal le lock écrit par npm 11 (« Missing … from lock file »). Échec silencieux : personne n'est alerté ;
  2. les relevés de `market_used_offers` ont donc plus de 45 jours et sont filtrés (`USED_OFFER_MAX_AGE_DAYS`) ;
  3. `sameRange` rejetait les titres collés (« S20FE », « 13promax ») ;
  4. le modèle n'est plus vendu neuf localement et `market-price-intel` ne renvoyait que le prix neuf :
     `usedReference` était calculé mais lu par personne ;
  5. `no_base_price` donne un score 0 affiché tel quel, avec une justification d'état sans objet.
- **Classification** : tâche planifiée non surveillée + contrat de réponse à moitié consommé + affichage qui confond
  « pas de prix » et « mauvais état ».
- **Résolution** : workflow sur Node 24 ; découpage des qualificatifs collés ; nouvelle source CoinAfrique
  (`_shared/coinAfriqueSource.js`, une requête par estimation, mise en cache) ; `referencePrice` se replie sur la
  médiane d'occasion quand il n'y a pas de neuf (`referenceKind: 'used'`) ; « À estimer » côté staff
  (`utils/trocScoreDisplay.ts`) et justification dédiée.
- **Prévention** : `tests/unit/sameRange.test.ts`, `tests/unit/coinAfriqueSource.test.ts`,
  `tests/unit/trocScoreDisplay.test.ts`. Règles : un workflow qui alimente la prod doit tourner sur la même version
  de Node que les autres ; un champ de réponse ajouté doit avoir un consommateur ou être retiré. Reste à faire :
  alerte quand le dernier relevé de `market_used_offers` dépasse l'âge maximal.

## 2026-11-25 — Modale commande : actions masquées par la barre du bas mobile

- **Symptôme** : sur téléphone, dans l'ERP, la fiche commande ouverte n'affiche pas les boutons de clôture (Livrée, Annulée…) ; seule leur bordure dépasse au-dessus de la barre de navigation.
- **Cause racine** : `OrderDetailModal` était rendue dans `<main>`, qui porte `relative z-10` (`adminUi.main`). Ce conteneur crée un contexte d'empilement : le `z-[70]` de la modale ne compte qu'à l'intérieur, et l'ensemble reste sous la barre `BottomNav` (`fixed z-50`).
- **Résolution** : rendu par `createPortal(…, document.body)`, comme `TrocVoucher`.
- **Prévention** : toute surcouche plein écran de l'ERP (`fixed inset-0`) passe par un portail vers `body`. 10 autres surcouches de `components/admin` n'en ont pas encore ; les migrer, ou fournir un composant de modale partagé qui l'impose.
- **Leçon** : un `z-index` élevé ne sert à rien si un ancêtre crée un contexte d'empilement. Vérifier les ancêtres (`z-*` positionné, `transform`, `filter`, `opacity`) avant de monter le `z-index`.

## 2026-11-26 — Cloudflare Pages : `_redirects` passe avant les fichiers

- **Symptôme** : en test local (`wrangler pages dev`), la règle `/* /spa.html 200` renvoyait aussi `/`, les pages pré-rendues et les assets vers le shell, et `/spa.html` était redirigé (308) vers `/spa`.
- **Cause racine** : supposé que Pages applique `_redirects` après les fichiers, comme le fourre-tout de `vercel.json`. Sur Pages, les règles passent avant les fichiers ; Pages ne relaie pas non plus vers un autre domaine.
- **Résolution** : Worker avec fichiers statiques (`wrangler.jsonc`, `cloudflare/worker.js`) : fichiers servis d'abord, code exécuté seulement sans fichier. Parité testée (`tests/cloudflare-miniapp-proxy.test.ts`).
- **Prévention** : `docs/engineering/HEBERGEMENT.md` documente la parité Vercel/Cloudflare ; tout portage d'hébergement se teste en local (`wrangler dev`) sur `/`, une page pré-rendue, un asset, un asset absent et une route SPA avant déploiement.
- **Leçon** : l'ordre de précédence règles/fichiers diffère d'un hébergeur à l'autre ; le vérifier dans la doc et en local, jamais par analogie.

## 2026-11-28 — Lock-Pay : recherche hors ligne du code balayait tout l'axe du temps (timeout test)

- **Symptôme** : `findValidUnlockCode` faisait timeout (>5 s) dans Vitest sur le cas « couvre les durées autorisées par défaut ».
- **Cause racine** : borne basse de balayage `Math.min(0, lastCoveredUntilDay + 1)` = 0 pour un appareil neuf → ~20 000 jours × 3 durées ≈ 61 000 HMAC calculés par appel.
- **Résolution** : fenêtre bornée autour de `nowDay` (`scanLowerBound = nowDay - maxDuration - slackDays`, `upperBound = nowDay + maxDuration + slackDays`). Hors fenêtre → `no_match`. Coût constant (≈ (2·maxDuration+2·slack)·|durées| HMAC).
- **Prévention** : une recherche par force brute sur une dérivation cryptographique doit toujours être bornée par une fenêtre relative à l'instant courant, jamais à partir d'une constante absolue. Test de non-régression inclus (`tests/lock-pay-code.test.ts`).
- **Leçon** : la validation hors ligne reproduit le calcul serveur sur une petite fenêtre temporelle ; l'anti-rejeu/expiration filtrent dans cette fenêtre, ils ne la dimensionnent pas.

## 2026-12-08 — Lock-Pay : « Donnée invalide » à l'enrôlement (edge enroll_device obsolète en prod)

- **Symptôme** : enrôlement Telegram live échoue après confirmation du nombre de tranches : « ❌ Donnée invalide. Recommencez l'enrôlement. »
- **Cause racine** : écart d'ordre de déploiement. Le bot (`telegram-bot-entry`) a été redéployé sans l'étape `customer_ref` (référence désormais auto-générée par la base, DEFAULT `LPE-####` + séquence `lock_pay.device_ref_seq`, migration `20261208_001` appliquée). Mais l'edge `enroll_device` déployée en prod était restée l'ANCIENNE version (v5) qui exigeait encore `customer_ref` : le bot n'en envoyant plus → `customer_ref_invalid` (400) → mappé en « Donnée invalide » (`mapEnrollError`). DB + code worktree corrects ; seul l'edge déployé était désynchronisé.
- **Résolution** : redéploiement de `enroll_device` (→ v6) avec les flags projet. Preuve : bump v5→v6, DB DEFAULT+séquence confirmés par introspection prod, 20/20 vitest (`telegram-lockpay-enroll*`). Confirmation end-to-end live = à refaire par le staff sur Telegram.
- **Prévention** : un changement de contrat entre le bot et une edge appelée (champ retiré du body) impose de redéployer LES DEUX fonctions dans le même lot — redéployer `telegram-bot-entry` ne redéploie PAS `enroll_device`. Checklist déploiement Lock-Pay : lister les edges appelées par le flux modifié et les redéployer ensemble ; vérifier la version live de chacune après coup.
- **Leçon** : deux Edge Functions se déploient indépendamment ; un contrat partagé (forme du body) n'est garanti que si les deux côtés sont à la même version déployée, pas seulement à la même version git.

## 2026-12-08 (correctif) — Lock-Pay « Donnée invalide » : la vraie cause était l'IMEI vide, pas l'edge stale

**Rectification de l'entrée « 2026-12-08 — Lock-Pay : "Donnée invalide" » (théorie edge stale/customer_ref) : FAUSSE.**
Le redéploiement de `enroll_device` n'avait rien changé — l'erreur persistait (confirmé KO + captures).

- **Symptôme** : à l'étape « Confirmer l'enrôlement » sur Telegram, « ❌ Donnée invalide. Recommencez l'enrôlement »,
  alors que l'écran de confirmation affichait des données valides (client, modèle, total, tranches). IMEI affiché « — ».
- **Cause racine** : `enroll_device/index.ts` validait l'IMEI de façon **inconditionnelle**. L'IMEI est pourtant
  **optionnel** ; quand le staff le saute (`-`), le bot stocke `draft.imei = ""`. L'edge recevait `""` et
  `validateImei("")` renvoie `{ok:false, error:"imei_invalid"}` (la chaîne vide n'est PAS un token de saut
  `-`/skip/passer). → 400 `imei_invalid` → `mapEnrollError` ligne 844 → « Donnée invalide ». Tout enrôlement
  **sans IMEI** échouait.
- **Pourquoi la 1re théorie était fausse** : « Donnée invalide » couvre SIX codes de champ, pas seulement
  `customer_ref`. Déduire `customer_ref` sans observer le code réel renvoyé était une supposition. Leçon :
  ne pas conclure sur une cause tant qu'on n'a pas isolé le champ exact (ici, relecture ligne-à-ligne de la
  séquence de validation de l'edge, faute d'accès aux logs/au secret opérateur pour curl direct).
- **Résolution** : edge rend l'IMEI optionnel (ne valider que si non vide ; `""` ⇒ `imei: null`). Redéployée v7.
- **Prévention vérifiable** : test `validateImei('')` doit être REJETÉ (`tests/lock-pay-enroll.test.ts`) — documente
  que l'edge doit garder la chaîne vide en amont. Règle générale : une entrée **optionnelle** ne se valide que
  si une valeur non vide est fournie (motif déjà en place pour `customer_ref`) ; ne jamais passer `""` à un
  validateur de format strict.
## 2026-12-17 — `create_order_atomic` acceptait le prix envoyé par le navigateur

- **Symptôme** : une commande web d'un téléphone à 1 135 000 FCFA a pu être enregistrée avec un total de 1 FCFA
  (commande d'essai `TESTPRICE-1026937789`, plus trois commandes anciennes à prix falsifié). Chaque commande
  réservait une unité de stock pendant 48 h.
- **Cause racine** : la fonction est ouverte à `anon` (nécessaire pour le checkout) et enregistrait `p_total` et le
  `price` de chaque ligne tels que reçus. Le total n'était calculé que dans `hooks/useCheckoutForm.ts`.
- **Classification** : sécurité (confiance accordée à une donnée client). Aucune livraison à prix falsifié constatée.
- **Résolution** : `20261217_001` ajoute `_order_priced_items` (non exécutable par `anon`/`authenticated`) : le prix
  de chaque ligne est relu dans `products`, un produit inconnu est refusé, et le total doit couvrir le sous-total
  catalogue moins le crédit d'un bon de troc validé du même téléphone. Les droits de `create_order_atomic` sont
  inchangés. La commande d'essai est annulée et sa réservation libérée.
- **Limites connues** : les frais de livraison ne sont pas recalculés (plancher seulement, `shortcut:` dans la
  migration). Les packs (`pack_<id>`) ne passaient déjà pas le checkout (« Stock insuffisant ») ; ils sont
  maintenant refusés avec « Produit introuvable dans le panier ».
- **Prévention** : `tests/integration/atomicSales.integration.test.ts` vérifie, avec la clé publique, qu'un total de
  1 FCFA est refusé. Règle : une fonction exécutable par `anon` ne fait confiance à aucun montant reçu ; tout prix
  est relu en base.

## 2026-12-17 — marketplace_payments lisible et modifiable par tout visiteur

- **Symptôme** : avec la clé publique du site, on pouvait lire toutes les lignes de `marketplace_payments`
  et en ajouter (52 lignes rejouaient une même transaction Campay).
- **Cause racine** : deux règles RLS ouvertes (`marketplace_payments_insert_anon` avec `WITH CHECK true`,
  `marketplace_payments_select_anon` avec `USING true`) et tous les droits de table donnés à `anon`.
- **Classification** : sécurité, contrôle d'accès trop large sur une table de paiement.
- **Résolution** : migration `20261217_002_marketplace_payments_ferme_anon.sql` (retrait des deux règles et
  des droits `anon`/`authenticated`). Les fonctions `create-marketplace-payment` et `get-payment-status`
  utilisent la clé service et ne sont pas touchées.
- **Limites connues** : les lignes déjà ajoutées par des visiteurs ne sont pas nettoyées ; le format de
  `campay_ref` n'est pas encore contrôlé dans `get-payment-status`.
- **Prévention** : toute table de paiement n'est accessible que par une fonction serveur ; à contrôler par
  une requête sur `pg_policies` (aucune règle `true` pour `anon` sur une table `*_payments`).

## 2026-12-17 — unbind_staff_by_telegram exécutable par tout visiteur

- **Symptôme** : avec la clé publique, un visiteur pouvait appeler `unbind_staff_by_telegram` et détacher
  le compte Telegram d'un membre du staff (déconnexion forcée du bot).
- **Cause racine** : la migration `20261020_009` la réservait à `service_role`, mais `anon` et
  `authenticated` avaient de nouveau le droit d'exécution (droits par défaut réappliqués à une recréation).
- **Classification** : sécurité, droit d'exécution trop large sur une fonction SECURITY DEFINER.
- **Résolution** : migration `20261217_003_unbind_staff_telegram_service_only.sql` (REVOKE pour
  PUBLIC/anon/authenticated, GRANT service_role). Aucun appel depuis le site.
- **Non modifié, volontairement** : `staff_login_hint` reste ouverte à `anon`, l'écran de connexion du
  staff l'appelle avant tout mot de passe (`services/staffLoginHint.ts`) ; la fermer bloquerait la connexion.
- **Prévention** : après tout `CREATE OR REPLACE FUNCTION` SECURITY DEFINER, répéter le REVOKE dans la même
  migration et contrôler `proacl` ; candidat à une règle dans `db:verify`.

## 2026-12-17 — Référence Campay insérée telle quelle dans l'URL de statut

- **Symptôme** : `get-payment-status` appelait `…/transaction/<campay_ref>/` avec le jeton marchand, sans
  contrôler `campay_ref`. Une ligne dont la référence valait `../balance#` détournait l'appel authentifié
  vers un autre chemin de l'API Campay.
- **Cause racine** : valeur lue en base traitée comme sûre, alors que la table acceptait les écritures de
  visiteurs (fermées par `20261217_002`).
- **Classification** : sécurité, entrée non validée à une frontière de confiance.
- **Résolution** : `isCampayTransactionRef` (UUID strict) dans `_shared/orderPayment.ts`, vérifié avant
  l'appel ; sinon réponse « pending » sans appel. Déployé (version 41). En production, toutes les vraies
  références (marketplace 218, troc 216) sont des UUID.
- **Near miss au déploiement** : la version en ligne (v40) contenait `normalizeFailureReason`, absent du
  `main` local (commit `48cfd7c`, branche `feat/hebergement-cloudflare-pages`). Déployer l'arbre local aurait
  retiré cette fonctionnalité ; le correctif a été appliqué sur la source téléchargée de la v40.
- **Prévention** : avant tout déploiement d'Edge Function, `supabase functions download` puis diff avec la
  source à déployer ; test `tests/order-paid-notification.test.ts` (`isCampayTransactionRef`).
