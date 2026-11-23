# ADR-006 — Bilan de mi-semaine : mercredi soir, comparé aux mêmes jours de la semaine passée

- **Statut** : proposé — 2026-11-18 (migration `20261118_001` non appliquée, fonctions non redéployées)
- **Contexte** : le bilan hebdomadaire (ADR-002) arrive le lundi, trop tard pour corriger une
  semaine qui décroche. Un bilan « depuis lundi » envoyé à la main le 18/11/2026 au groupe de test,
  comparé aux mêmes jours de la semaine passée, a été jugé utile ; la direction veut l'automatiser.

## Décision

1. **Réutiliser la chaîne d'ADR-002**, sans nouveau mécanisme : fonction SQL
   `notify_midweek_digest(p_day date)` (SECURITY DEFINER, service_role seul) → une notification
   `midweek_digest` dans `admin_notifications` → outbox → `notify-staff` (in-app, Telegram,
   WhatsApp). Mise en forme, faits WhatsApp et troncature partagés via `isCashDigest()`
   (`_shared/weeklyDigest.ts`) ; `isWeeklyDigest()` reste strict pour ne rien changer au lundi.
2. **Nouveau type d'événement** plutôt qu'un paramètre de `weekly_digest` : dedup, routage par groupe
   (`report.midweek_digest` côté Trigenys Notify) et désactivation restent indépendants.
3. **Période** : lundi → jour J (heure de Douala, par défaut le jour même), comparée à lundi → J-7.
   Dedup `midweek_digest.<IYYY>-W<IW>` : un seul envoi par semaine, rejeu sans effet.
4. **Mercredi 22 h 30 Douala** (`30 21 * * 3` UTC, job `midweek-digest-wednesday`) : les rapports
   arrivent après 20 h ; 22 h 30 laisse le temps à ceux du mercredi. Un rapport encore absent est
   signalé « pas de rapport » et listé dans « À noter », pas inventé.
5. **Comparaison à boutiques égales** : le pourcentage du total ne compte que les boutiques ayant
   des rapports sur les deux périodes ; une boutique nouvelle est affichée sans comparaison.
6. **Seuil d'alerte** : entrées en baisse de 30 % ou plus (`v_drop_alert_percent`) → ligne
   « À noter ». Valeur nommée dans la migration, à ajuster par une nouvelle migration.
7. **Dettes** : même règle que les autres bilans (`store_debts` ouvertes sinon `debts_snapshot`),
   évolution comparée au dernier rapport d'au moins 7 jours. Agrégats seulement, aucune donnée client.

## Conséquences

- Nouveau comportement par défaut à l'application de la migration (`NOTIFICATIONS.md`).
- **Ordre de déploiement** : (1) Worker Trigenys Notify avec `report.midweek_digest` et
  `WAHA_EVENT_GROUPS_JSON` qui le restreint au groupe de test — sinon il part vers tous les groupes
  du projet ; (2) `npm run db:apply -- supabase/migrations/20261118_001_midweek_digest.sql` ;
  (3) redéploiement de `notify-staff` ; (4) si `TELEGRAM_EVENT_TYPES` / `WAHA_EVENT_TYPES` sont
  surchargés, y ajouter `midweek_digest`.
- Retour arrière : `SELECT cron.unschedule('midweek-digest-wednesday');` suffit à couper l'envoi.
