# ADR-006 — Événement dédié pour une offre troc corrigée

- **Statut** : accepté — 2026-11-17.
- **Lié à** : [ADR-004](./ADR-004-troc-offer-shop-price-cap.md) (le recalcul crée la tâche « prévenir le client »).

## Contexte

Le recalcul d'un dossier (`save-trade-in`, action `recalculate`) crée une tâche staff quand l'offre vue par le
client change (`customerContactTask`, `_shared/tradeInRecalc.ts`). Elle était émise sous `troc_submitted`.
Telegram et la cloche in-app affichent le titre (« À faire — prévenir le client »), mais le relais WhatsApp
(Trigenys Notify) traduit `troc_submitted` en `barter.requested`. Le groupe recevait donc « Nouvelle demande de
troc » avec le seul nom de l'appareil : l'offre corrigée, le bon et l'action attendue étaient perdus.

## Décision

- Nouveau type Xeption `troc_offer_revised`, alias Notify `barter.offer_revised`, priorité `high`, relayé par
  défaut sur WhatsApp (`WAHA_DEFAULT_EVENT_TYPES`) et dans `DEFAULT_STAFF_EVENT_TYPES`.
- Faits envoyés (liste blanche existante de Notify, aucun nouveau champ) : `subject` (appareil),
  `voucherOfferXaf`, `cashOfferXaf`, ou `outcomeReason` si l'offre corrigée est refusée, `voucherReference`,
  `expiresAtText`. Le nom et le téléphone du client ne quittent jamais Xeption.
- Notify rend « *Offre troc corrigée* » avec ces lignes, puis l'action « écrire au client sur WhatsApp depuis le
  numéro boutique et joindre le bon ». Pas d'emoji, comme les messages de suivi.

Alternatives écartées : analyser « Offre corrigée » sous `troc_submitted` (le titre resterait « Nouvelle demande
de troc », faux) ; envoyer le titre brut (contraire au contrat Notify : jamais de texte libre).

## Conséquences

- **Ordre de déploiement** : le Worker Notify (branche `feat/barter-offer-revised`) avant `save-trade-in` et
  `notify-staff`. Sinon Notify répond HTTP 400 et la tâche n'arrive que sur Telegram et in-app.
- Si `TELEGRAM_EVENT_TYPES` ou `WAHA_EVENT_TYPES` sont fixés dans les secrets Supabase, y ajouter
  `troc_offer_revised`, sinon le canal l'ignore.
- Les tâches déjà émises sous `troc_submitted` ne sont pas réécrites.
- Garde-fou : `tests/waha-notify-channel.test.ts` (miroir des `ALLOWED_TYPES` Notify, faits sans identité client).
