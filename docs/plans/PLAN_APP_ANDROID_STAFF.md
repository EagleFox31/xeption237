# App Android staff — cadrage

Statut : cadrage validé le 2026-11-25 (« app de complément »). Aucun code écrit.

## Décision

L'app **ne double pas** le bot Telegram. Elle sert de **porte d'entrée** vers Telegram et apporte
**uniquement ce que Telegram ne sait pas faire** (accès natif au téléphone).

| Reste dans Telegram (existant) | Apporté par l'app |
|---|---|
| Ventes, caisse et clôture, stock, prix, dettes, troc, RH | Accueil guidé vers le bot et le groupe staff |
| Alertes commandes, bilans jour/semaine (notifications) | Impression des factures (Bluetooth ESC/POS) |
| Mini App (`telegram-miniapp-api`) : stock, trocs, marketplace, images | USSD (Mobile Money) |
| | Appareil photo (troc, IMEI) |
| | Hors ligne (plus tard) |

Raison : les notifications, rapports et saisies existent déjà côté bot ; les refaire = deux codes
à maintenir pour le même besoin.

## Technique

- **Capacitor** autour de l'app React existante (`/admin`) : un seul code, pas de réécriture.
  Une TWA (site emballé) est écartée : pas d'USSD ni de Bluetooth natif.
- Briques existantes réutilisées :
  - liaison Telegram : `LinkTelegramButton` + RPC `create_telegram_link_code` (code unique, 10 min)
    + `utils/telegramLink.ts` ;
  - liens profonds bot : `supabase/functions/_shared/telegramStartPayload.ts` ;
  - droits staff : RBAC existant (`is_staff_member`, rôles), rien de nouveau ;
  - `public/manifest.json`, icônes 192/512 + maskable.
- Plugins : `@capacitor/camera`, plugin Bluetooth ESC/POS (à choisir après test sur l'imprimante
  réelle), plugin Android maison pour l'USSD (`TelephonyManager.sendUssdRequest`, permission
  `CALL_PHONE`).
- Build : Java 21 + Android SDK présents en local ; tout build Docker/Gradle plafonné
  (`-Xmx` borné, `--max-workers=2`).

## Découpage

| Version | Contenu | Critère de fin |
|---|---|---|
| **V1** | Coque Capacitor + accueil Telegram (installer Telegram si absent → lier le compte → rejoindre le groupe) + bandeau « compte non lié » + appareil photo | APK installée sur un vrai téléphone staff, compte lié de bout en bout |
| **V2** | Impression facture/ticket depuis une commande | Ticket imprimé sur l'imprimante de la boutique |
| **V3** | USSD Mobile Money | Code lancé depuis l'app, réponse lue si besoin |
| **V4** | Hors ligne | Consultation sans réseau ; saisie seulement si règle anti-double-vente définie |

Chaque version est livrée, testée sur un vrai téléphone, puis validée avant la suivante.

## Questions ouvertes (bloquent la version indiquée)

1. **V2** — modèle d'imprimante et format (ticket 58 / 80 mm ou A4).
2. **V3** — but de l'USSD : lancer un paiement, vérifier une réception, lire un solde ? Faut-il lire
   la réponse automatiquement ?
3. **V4** — hors ligne : consultation seule, ou saisie de ventes/encaissements ?
4. **V1** — distribution : APK envoyée directement ou Play Store ? Tous les téléphones staff sont-ils
   Android ?
5. **V1** — la direction veut-elle voir la liste des membres staff pas encore liés à Telegram ?
