# PASSATION — Backend Lock-Pay (schéma lock_pay, Supabase Xeption)

## 2026-11-28 14:09 — Backend MVP livré ET appliqué en prod

**État : déployé en prod Xeption (ref tawnusmfyvugqczaydat) avec accord explicite du user.**

- **PR** : https://github.com/EagleFox31/xeption237/pull/76 (branche `claude/lock-pay-backend-01b66c` → `main`, ouverte, non mergée).
- **Migration** `20261128_001_lock_pay_schema.sql` : APPLIQUÉE (via `npm run db:apply`, connexion Postgres directe). Tables `device/installment/unlock_code/payment` présentes, RLS ENABLE+FORCE sur les 4. Droits : `postgres` + `service_role` uniquement ; `anon`/`authenticated` = aucun grant, pas même USAGE du schéma (vérifié).
- **Secrets Supabase posés** : `LOCK_PAY_SECRET_KEY` (chiffrement device_secret) + `LOCK_PAY_OPERATOR_SECRET` (auth appelant). Valeurs générées aléatoirement, jamais loggées. `LOCK_PAY_SECRET_KEY` aussi dans le `.env` local du worktree (gitignored) pour le seed — **même valeur** que le secret Supabase.
- **Edge Function** `generate_unlock_code` : DÉPLOYÉE (`--no-verify-jwt --use-api`). Smoke test : POST sans `x-lock-pay-secret` → HTTP 401 (garde d'auth OK).
- **Seed** : 3 appareils fictifs insérés (LP-TEST-001/002/003), 10 échéances. Aucune donnée client réelle.
- **Tests** : 22 Vitest verts (`tests/lock-pay-code.test.ts`, `tests/lock-pay-secret.test.ts`).

## Verrous / à savoir
- `LOCK_PAY_OPERATOR_SECRET` n'a PAS été capturé en clair après génération (seulement dans Supabase secrets). Pour tester le happy-path de la fonction, le relire côté dashboard Supabase ou le re-poser.
- Supabase CLI non `link`é : toujours passer `--project-ref tawnusmfyvugqczaydat` (deploy ET secrets).
- `.env` du worktree contient désormais `LOCK_PAY_SECRET_KEY` (gitignored, non commité). Ne pas le committer, ne pas l'afficher.

## Prochaine étape (hors scope de cette session)
- App Android staff (session séparée) : réimplémenter le même HMAC offline (message `LOCKPAY1|{deviceId}|{coveredUntilDay}|{durationDays}`, RFC 4226, jour UTC = floor(epoch_ms/86_400_000)), mémoriser `lastCoveredUntilDay`, re-bloquer au-delà de `coveredUntilDay`.
- Tranche « rachat boutique staff » et câblage bot Telegram/WhatsApp vers `generate_unlock_code`.

## 2026-11-28 14:13 — Passation commitée
- `PASSATION-lock-pay.md` commité sur la branche `claude/lock-pay-backend-01b66c` (PR #76). `.claude/sessions.json` reste local (dossier `.claude/` gitignored) — registre passation local, non versionné, normal.
- Aucun autre fichier non commité côté code : tout le backend Lock-Pay (migration, fonction, helpers, seed, tests) était déjà dans le commit `c16fd3b`.
- Reprise : relire l'entrée 14:09 ci-dessus (état prod complet). Rien à refaire côté prod ; prochaine étape = app Android + tranche rachat boutique.
