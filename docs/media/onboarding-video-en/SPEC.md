# Vidéo d'onboarding — Xeption Staff

GOAL:    à la fin, le vendeur sait les 4 réflexes de l'app (encaisser, noter une dette, demander un code de déblocage, lier Telegram) et touche « Commencer ».
OUTPUT:  HyperFrames 1080x1920, 30 fps ; livrée en 720x1280 H.264 (CRF ~30), muette (lecture auto sans son dans l'app).
TIME:    50 s x 30 = 1500 frames. Silence voulu : lecture auto muette, en boutique bruyante ; tout est lisible à l'écran.
LOOK:    médium = l'UI réelle de l'ERP staff (adminUi) en gros plan : fond #000 avec quadrillage tech-grid 4 % blanc, cartes bg #111 bord 1 px blanc 10 %, rayon 18 px.
         encre #FFFFFF ; secondaire blanc 60 %. Accent unique or #FFD700 : un seul élément par plan (le montant, le bouton, le code).
         Titres Rajdhani 700, 96 px, tracking -1 %, MAJUSCULES ; corps Outfit 400/600, 40-48 px. Rien sous 32 px.
         Ombre carte 0 24 px 60 px rgba(0,0,0,.5). Pas de grain, pas de vignette, pas de lueur.
OBJECTS: écran d'accueil staff (tuiles Caisse / Dettes / Troc / Commandes) ; ticket d'encaissement (article, montant, mode de paiement) ;
         fiche dette (total, versé, reste, barre de progression) ; bilan du soir (encaissé, dettes, total) ;
         carte « téléphone vendu à crédit » avec cadenas et bouton « Demander le code » ; bulle de message privé barrée ;
         notifications Telegram (avion en papier, titre, ligne). Un doigt = pastille blanche 64 px qui « tape » (scale 1→0.85→1).
MOTION:  entrée power3.out 18 f ; déplacement power2.inOut 24 f ; sortie power2.in 12 f ; chiffres qui comptent en 30 f.
         Un geste principal par plan, secondaire à 60 % décalé de 4-6 f. Titres posés puis immobiles.
SHOTS:
  S1 0-5 s     accueil : le X se pose, tuiles en grille ; titre « TOUTE LA BOUTIQUE DANS VOTRE POCHE ».
  S2 5-14 s    caisse : tap « Encaisser », ticket 185 000 FCFA Mobile Money monte, compteur du jour s'incrémente ; « CHAQUE VENTE, TOUT DE SUITE ».
  S3 14-22 s   dette : fiche 120 000, versement 50 000, la barre avance, reste 70 000 en or ; « CHAQUE DETTE AUSSI ».
  S4 22-29 s   bilan : 3 lignes qui comptent, total en or ; « LE BILAN DU SOIR SE FAIT TOUT SEUL ».
  S5 29-40 s   déblocage : bulle « envoie-moi le code » barrée, carte crédit + tap « Demander le code », code 6 chiffres en or ; « LE CODE SE DEMANDE DANS L'APP ».
  S6 40-50 s   Telegram : 2 notifications tombent ; « LIEZ VOTRE TELEGRAM » puis X + « C'EST PARTI ».
BANNED:  lueur/néon, dégradés violets, cartes en verre, trois cartes en rang, tout qui glisse vers le haut en même temps, texte qui bouge pendant la lecture, logo en coin, données réelles (montants et noms illustratifs).
QA:      frames 2.5, 10, 19, 26, 36, 47 : titre lisible, un seul accent or, rien dans les 170 px du haut (bouton Passer de l'app).
