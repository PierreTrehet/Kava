# Kava · Contrôle visuel et fonctionnel de l’interface

Revue locale des 21 et 22 décembre 2026, UTC. L’évaluation porte sur l’interface React de la branche `codex/kava-maintenance`, rendue dans Edge. Elle ne vaut pas validation d’un installateur Windows.

## Revue de la version compacte

[Plateformes](docs/images/kava-0.2-platforms.png) · [Téléchargements](docs/images/kava-0.2-downloads.png) · [Bibliothèque](docs/images/kava-0.2-library.png) · [Panneau réduit](docs/images/kava-0.2-compact.png) · [Lecteur vertical](docs/images/kava-0.2-video.png) · [Choisir un média](docs/images/kava-0.2-picker.png) · [Filtres combinés](docs/images/kava-0.2-filtered.png) · [Conversion](docs/images/kava-0.2-conversion.png) · [Définition](docs/images/kava-0.2-quality.png)

La maquette retenue figure dans `target/Kava-maquette.html` et `output/playwright/Kava-maquette.pdf`. Une seconde passe répond aux retours sur la densité, le contraste du logo, les fenêtres et les actions disponibles. Le comparatif interactif local `output/playwright/kava-audit/index.html` présente dix-sept paires de captures à dimensions identiques. Choisir une vue, puis « Comparer » pour déplacer la séparation. Les fichiers de travail restent hors du dépôt.

Les mesures ci-dessous comparent les deux versions de l’interface dans Edge en français à 1 487 × 1 058 pixels, à 100 %, avec le même contenu. Le bandeau de démonstration de 26 px est présent des deux côtés du comparatif. Les captures du README illustrent la version 0.2.0 avec des données de démonstration.

| Repère | Première version | Version compacte |
| --- | --- | --- |
| Navigation ouverte | 297 px | 242 px, logo d’origine dont le texte est mis en contraste par la feuille de style |
| Navigation réduite | 80 px | 65 px, commandes de création toujours accessibles |
| Champ de téléchargement | 1 125 × 58 px | 613 × 40 px, accès au lot et au catalogue sur la même ligne |
| Ajouts récents | 5 pochettes de 213 px | 7 pochettes de 157 px, deuxième ligne visible |
| Sélection sur une carte | 30 px | Repère de 18 px dans une zone de 34 px |
| Lecteur persistant | Hauteur de 126 px et bouton de lecture de 56 px | 86 px et 42 px |

![Bibliothèque de Kava avec les médias de référence](docs/images/kava-0.2-library.png)

Les fichiers SVG d’origine du logo et de la feuille sont intacts. Le fond crème et le panneau vert, la typographie Manrope, le jaune des commandes et l’hibiscus reprennent la direction de la maquette. Les pochettes et les vidéos restent entières. Les clips de vérification sont décrits avec leurs [attributions](docs/ameliorations-kava.md#essais-sur-des-sources-publiques).

### Scénarios de la dernière passe

| Zone | Critère vérifié | Preuve locale |
| --- | --- | --- |
| Plateformes | Les quatre compteurs filtrent le catalogue. Les réussites locales disposent de leur propre filtre. Un profil indisponible et une publication du même service peuvent afficher deux états. La fermeture puis la réouverture conservent les observations valides. | `14-plateformes`, `14-recherche`, `scripts/platforms-ui.mjs` |
| Téléchargements | La ligne ouvre le détail, le menu propose les actions du transfert. La file et la fiche concordent sur les échecs et les tentatives. Un lot signale la ligne des entrées à corriger. | `19-menu`, `16-detail`, `16-fin`, `15-lot` |
| Organisation | La création de playlist permet de choisir les titres. La création de dossier affiche les chemins selon le type de média. Le clavier et l’annulation restent disponibles. | `12-playlist-nom`, `13-dossier-nom`, `scripts/library-smoke.mjs` |
| Lecture | La file garde le titre courant visible. Dans le navigateur, le mini-lecteur flotte sur le contenu, se déplace et se redimensionne. Le mode automatique s’active en réduisant la fenêtre de la bibliothèque. Le sélecteur et les réglages de conversion restent utilisables en petite largeur pendant la lecture. La lecture continue pendant la transition. | `17-file`, `11-mini`, `scripts/mini-player.test.mjs`, `scripts/conversion-ui.mjs` |
| Nouvelle conversion | La recherche sans accents se combine avec la playlist, le dossier, la source et le type. Les totaux suivent chaque choix. Une recherche vide de résultats se réinitialise en un clic. Les flèches et les touches Début et Fin traversent aussi les lignes hors écran. | `21-conversion`, `scripts/conversion-ui.mjs` |
| Conversion | Le changement de fichier retrouve les filtres de la sélection. Le raccourci d’extraction ouvre le choix de la piste et du débit. Un fichier muet ne lance aucune extraction. Le résultat lu est la copie réellement produite. | `20-convertv`, `20-converta`, `scripts/conversion-ui.mjs` |
| Listes de choix | Menus crème, repère de sélection vert, textes longs, clavier et fermeture du seul menu au premier appui sur Échap. L’affichage dépend de la prise en charge des listes personnalisables par le moteur du navigateur. | `qa-menu-height.png`, `qa-conversion-sources.png`, `scripts/ui-smoke.mjs` |
| Langues | Les contrôles de langue, les libellés, les dialogues et le sens de lecture ont été testés sur treize vues dans chacune des dix langues. | `scripts/languages-ui.mjs` |

Les noms abrégés désignent les PNG des répertoires `avant` et `apres` de `output/playwright/kava-audit`. Les tests automatisés de la fenêtre native simulent les commandes Tauri. La vérification Windows reste séparée.

## Findings

Le tableau retrace les écarts corrigés durant les deux passes. Les noms de fichiers désignent les captures après correction dans `output/playwright`.

| Priorité et zone | Observation initiale et conséquence | Correction et preuve |
| --- | --- | --- |
| P1 · Téléchargements | Un échec apparaissait également comme terminé. Le détail ne permettait pas de distinguer une erreur de conversion. | États séparés, explication et action de reprise, retrait distinct. `download-error.png`, `qa-downloads.png` et test de filtrage. |
| P1 · Vidéo | Après une reprise à zéro, le focus perdu empêchait la fermeture par Échap. | Retour au lecteur, raccourcis non modaux et vérification après « Recommencer ». `video-shortcuts.png`, `video-direct.png` et `scripts/video-smoke.mjs`. |
| P2 · Mosaïque | Une colonne de trop modifiait la densité et les libellés touchaient le lecteur à certaines hauteurs. | Calcul du nombre de colonnes sur la largeur utile, espacement dépendant de la hauteur. `qa-home.png`, `qa-library-1280.png` et `qa-library-1440.png`. |
| P2 · Bibliothèque | L’en-tête de liste se décalait d’une barre de défilement. Une case cochable restait visible après un clic. | Alignement du défilement et focus clavier distingué du clic. `qa-list.png`, `qa-compact.png` et `selection.png`. |
| P2 · Reprises et médias | Cartes trop uniformes panneau ouvert, première carte trop large en mode réduit. Une source était inconnue ou doublée. Des bandes apparaissaient sur les pochettes presque carrées. | Proportions adaptées à chaque mode, carré pour les pochettes, origine calculée par fournisseur et hôte. `qa-home.png`, `qa-rail.png` et `sources-library.png`. |
| P2 · Navigation et audio | Hibiscus tronqué, texte du lecteur vide coupé et rail superposé sans isoler le contenu en petite largeur. | Ajustement de l’illustration, texte court, arrière-plan inerte et fermeture par Échap. `qa-idle.png`, `qa-overlay-420.png`, `qa-overlay-690.png`. |
| P2 · Petite fenêtre | Les commandes de lecture se chevauchaient. Le haut de la file repoussait le premier transfert et masquait Pause. | Pied adapté, filtres en sélecteur et action en première ligne avec nom accessible. `qa-library-420.png` et `qa-downloads-420.png`. Un test compare le bas du bouton au haut du lecteur. |
| P2 · Transferts et réglages | Les actions collectives forçaient un retour à la ligne. Les interrupteurs perdaient leurs proportions sur des largeurs intermédiaires. | Recherche flexible et taille des interrupteurs préservée. `qa-downloads-1120.png` et `qa-system-1120.png`. |
| P2 · Mise à jour | Un installateur manuel déjà téléchargé pouvait encore inviter à une installation alors qu’une version était prête pour la fermeture. | La consigne de fermeture est prioritaire. `update-staged.png` et scénario d’activation puis désactivation de `scripts/settings-ui.mjs`. |
| P2 · Contraste | L’hibiscus éclaircissait l’arrière-plan du libellé Réglages sur la fenêtre de 1 280 × 720. | Fond vert renforcé derrière la commande, contrôlé sur `qa-library-low.png` et l’aperçu local. |

## Open Questions

Aucun arbitrage visuel en attente. Les commandes de fichiers et la mise à jour de Kava sont simulées dans le navigateur. Les essais Rust et les outils Windows ont des tests distincts. La vérification native de WebView2, de la Corbeille, du mini-lecteur sur plusieurs écrans et de la mise à niveau signée reste réservée à la compilation Windows.

## Implementation Checklist

- [x] Comparer navigation ouverte, réduite, redimensionnée et persistante. Vérifier le clavier et le double-clic dans `sidebar-resize.png` et le test d’interface.
- [x] Parcourir la bibliothèque, les favoris, les playlists, les dossiers, les filtres, la sélection, la confirmation des chemins et l’annulation. Vérifier la recherche, les vues et la reprise de 5 000 médias.
- [x] Contrôler les modes standard et expert, lots et doublons, choix dans une playlist distante et états de transfert. Voir [Téléchargements](docs/images/kava-0.2-downloads.png), `qa-transfer-youtube.png`, `expert.png`, `batch.png` et `playlist-download.png`.
- [x] Lire les médias réels, changer de piste audio, réordonner la file, reprendre, mettre en pause, tester les sous-titres, les raccourcis, l’incrustation et le plein écran. Voir [Lecteur vertical](docs/images/kava-0.2-video.png) · [Choisir un média](docs/images/kava-0.2-picker.png) · [Filtres combinés](docs/images/kava-0.2-filtered.png) · [Conversion](docs/images/kava-0.2-conversion.png) · [Définition](docs/images/kava-0.2-quality.png), `qa-square.png`, `qa-landscape.png`, `source-instagram.png` et `video-settings.png`.
- [x] Ouvrir les conversions audio et vidéo, vérifier le chemin de sortie et l’historique. Basculer les dix langues, y compris la présentation droite à gauche. Simuler le téléchargement d’une version, sa vérification, un rejet, l’annulation, la fermeture de la fenêtre de progression et la conservation de l’activité.
- [x] Contrôler les 70 captures et les relevés dans `output/playwright/qa-geometry.json`. Fenêtres de 420 × 600, 690 × 620, 780 × 670, 1 024 × 660, 1 120 × 740, 1 280 × 720, 1 280 × 800, 1 440 × 900, 1 487 × 1 058 et 1 920 × 1 024. Aucun débordement de page ni élément persistant hors cadre signalé. Aucune erreur JavaScript ou console enregistrée pendant ces parcours.

## Follow-up Polish

Vérifier visuellement les facteurs d’échelle Windows de 125 % et 150 % dans le WebView2 de diffusion. Les images et mesures ci-dessus ont été prises à 100 %.

**Bilan** — Les parcours contrôlés dans Edge ont réussi. La validation sur le bureau Windows reste à faire.
