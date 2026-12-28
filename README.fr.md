<h1 align="center"><img src="src/assets/KavaLeafIcon.svg" width="36" alt=""> Kava</h1>

<p align="center">Téléchargez, organisez et lisez vos médias sur Windows et Android.</p>

<p align="center">
  <strong><a href="https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava_0.4.11_x64_fr-FR.msi">Télécharger Kava 0.4.11 pour Windows x64</a></strong>
  · <a href="https://github.com/PierreTrehet/Kava/releases/tag/v0.4.11">Notes de version</a>
  · <a href="#installation">Installation</a>
  · <a href="README.md">English README</a>
</p>

<p align="center">
  <strong><a href="https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-0.4.11-arm64-v8a.apk">Télécharger Kava 0.4.11 pour Android (ARM64)</a></strong>
  · <a href="https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-0.4.11-universal.apk">APK universel</a>
  · <a href="https://github.com/PierreTrehet/Kava/releases/tag/v0.4.11">Notes de version</a>
  · <a href="https://github.com/PierreTrehet/Kava/blob/v0.4.11/docs/android.md">Guide Android</a>
</p>

<p align="center">
  <strong><a href="https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-Chrome-1.1.1.zip">Télécharger Kava pour Chrome 1.1.1 (ZIP)</a></strong>
  · <a href="https://github.com/PierreTrehet/Kava/blob/v0.4.11/docs/chrome.md">Installation sur Windows</a>
</p>

![La bibliothèque de Kava avec les vidéos à reprendre, les ajouts récents, les playlists et le lecteur audio](docs/images/kava-0.2-library.png)

## Version en préparation

Les sources contiennent **Kava 0.5.0** pour Windows et Android, avec le **panneau Chrome 1.2.0** pour Windows. Les téléchargements ci-dessus restent ceux de Kava 0.4.11 et de son extension 1.1.1.

- [Garder un lien et le lire dans Kava](docs/ecosysteme.md). Ajoutez une page sans télécharger le média. Pour un titre compatible, conservez ensuite une copie hors connexion sur la même fiche, avec les favoris, les playlists et la reprise.
- [Associer le PC par QR et envoyer en Wi-Fi](docs/appareils.md). Le catalogue est vide au départ. Choisissez les titres à partager, les playlists à suivre et les fichiers à emporter.
- [Diffuser vers un téléviseur depuis Android](docs/cast.md). Google Cast exige un écran compatible sur le même réseau privé. Le format doit être lisible par le récepteur.
- [Relier Chrome à Kava Windows](docs/chrome.md). Le panneau peut repérer plusieurs lecteurs dans l’onglet choisi, proposer un aperçu et préparer une sélection pour le téléphone. La disponibilité des médias dépend de la source et des droits d’accès.

Le [guide des quatre livraisons](docs/ecosysteme.md) détaille les 80 fonctions et leurs limites. Pour préparer une installation de test, voir [la mise à niveau Windows](docs/windows-packaging.md) et [la construction Android](docs/android.md).

## Installation

### Android 10 ou plus récent

Choisissez l’**APK ARM64** pour la plupart des téléphones récents ou l’**APK universel** en cas de doute. Ouvrez le fichier sur votre téléphone. Si Kava est déjà installé, choisissez **Mettre à jour** pour conserver votre bibliothèque et vos playlists. L’application Android est en français et conserve ses données sur l’appareil. [Empreintes SHA-256 Android](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/SHA256SUMS.txt)

### Windows

Choisissez un seul installateur. Pour une mise à jour, terminez les transferts et quittez Kava. Utilisez l’icône près de l’horloge si Kava fonctionne en arrière-plan. Conservez le même format d’installation.

| Windows x64 | Fichier |
| --- | --- |
| Installation MSI en français | [Kava_0.4.11_x64_fr-FR.msi](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava_0.4.11_x64_fr-FR.msi) |
| Assistant d’installation en français ou en anglais | [Kava_0.4.11_x64-setup.exe](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava_0.4.11_x64-setup.exe) |
| Vérification des fichiers | [Empreintes SHA-256](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/SHA256SUMS.txt) |

Les deux installateurs incluent **yt-dlp, FFmpeg, FFprobe et mpv**. Kava utilise WebView2. Cette version est distribuée sans signature de code. Windows peut afficher un avertissement ou bloquer l’installation. Conservez les protections de votre poste activées.

### Extension Chrome pour Windows

[Téléchargez l’archive ZIP](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-Chrome-1.1.1.zip) et décompressez-la dans un dossier permanent. Installez Kava 0.4.11 sur le PC, puis suivez le [guide de connexion 1.1.1](https://github.com/PierreTrehet/Kava/blob/v0.4.11/docs/chrome.md) pour enregistrer le connecteur et charger le dossier `chrome` dans Chrome 116 ou ultérieur. Le panneau peut lancer Kava en arrière-plan, afficher les miniatures et régler la qualité pour un titre ou toute la sélection.

## Nouveautés de Kava 0.4.11

- **Windows et Android**. Choisissez des stories vidéo Instagram dans une collection, y compris « À la une ». Kava vérifie le son d’origine avant de valider le MP4. Une connexion à Instagram dans Kava peut être nécessaire.
- **Windows**. Gardez le lecteur vidéo dans la barre inférieure pendant la navigation, réorganisez la file audio et vidéo et utilisez l’index des artistes pour parcourir votre bibliothèque.
- **Android**. Déplacez les titres dans la file par appui long, passez en plein écran en tournant le téléphone et ajustez le cadrage à deux doigts.

## Découvrir Kava pour Windows

### De la bibliothèque au lecteur

Reprenez une vidéo là où vous l’avez laissée ou lancez une playlist. La mosaïque met les pochettes en avant. La [vue liste avec navigation réduite](docs/images/kava-0.2-compact.png) affiche la source, le format et le classement de chaque fichier. Combinez les filtres de source, de dossier et de playlist pour retrouver un titre.

| Musique et file de lecture | Lecteur vidéo |
| --- | --- |
| [![Écoute du titre Ocean Breeze et liste des morceaux suivants](docs/images/kava-0.2-now-playing.png)](docs/images/kava-0.2-now-playing.png) | [![Vidéo en lecture avec choix des pistes, vitesse et raccourcis](docs/images/kava-0.2-video.png)](docs/images/kava-0.2-video.png) |
| Réorganisez les prochains titres ou passez au mini-lecteur. | Choisissez une piste audio, activez les sous-titres ou passez en plein écran. |

### Téléchargements et choix des pistes

Collez un lien pour lancer l’analyse. Le mode standard propose des choix simples. Le [mode expert](docs/images/kava-0.2-expert.png) permet de sélectionner un MP4 direct ou d’associer une piste audio à la vidéo. Une source muette reste téléchargeable. Pour traiter un lot, ajoutez jusqu’à **50 liens** ou sélectionnez les titres d’une playlist.

![File des téléchargements avec progression, pause, accès au fichier terminé et reprise après erreur](docs/images/kava-0.2-downloads.png)

**Plateformes compatibles** vérifie les types de liens de 1 031 services avec yt-dlp et les incidents signalés. Au collage, Kava indique si le type de lien risque d’échouer. Les essais vidéo sur YouTube, X et Instagram sont facultatifs. [Comment lire les résultats](docs/plateformes.md).

### Conversion locale

Retrouvez un média dans vos dossiers et playlists, puis choisissez votre sortie. Vous pouvez extraire un MP3, convertir une vidéo en MP4, MKV ou WebM ou copier des pistes compatibles sans réencodage.

| Choisir un fichier | Régler la sortie |
| --- | --- |
| [![Recherche dans la bibliothèque par playlist, dossier, source et type de média](docs/images/kava-0.2-picker.png)](docs/images/kava-0.2-picker.png) | [![Préparation d’un MP4 avec aperçu du nom du fichier et réglages avancés](docs/images/kava-0.2-conversion.png)](docs/images/kava-0.2-conversion.png) |

Les captures montrent des exemples locaux et des [médias du domaine public américain](docs/ameliorations-kava.md#essais-sur-des-sources-publiques). La file de téléchargement est simulée.

## Utilisation

<details>
<summary><strong>Raccourcis, playlists, dossiers et transferts</strong></summary>

| Besoin | Parcours |
| --- | --- |
| Récupérer un titre | Coller un lien dans Téléchargements. En mode standard, choisir le format puis lancer le téléchargement. Les paramètres de radio automatique d’un lien YouTube sont écartés pour un titre individuel. |
| Vérifier une source | Dans **Plateformes compatibles**, choisir **Vérifier les 1 031 plateformes** pour relancer yt-dlp. Coller une adresse affiche le diagnostic du type de lien. **Essais vidéo** vérifie séparément trois publications publiques. L’option quotidienne est facultative. |
| Consulter un transfert | Cliquer sur la ligne pour afficher le détail. Les trois points ouvrent les actions disponibles pour ce transfert. |
| Choisir une piste ou une qualité précise | Ouvrir le mode expert. Choisir une vidéo directe ou une vidéo avec piste audio au choix. Une source muette reste sélectionnable avec un avertissement. Pour une playlist, sélectionner les éléments à traiter. |
| Gérer plusieurs liens | Utiliser **Ajouter plusieurs liens**. Le dialogue accepte jusqu’à 50 liens distincts et signale les doublons. Les échecs ont leur propre filtre et une action de reprise. |
| Ajuster la navigation | Réduire le panneau avec le bouton du logo ou `Ctrl+B`. Faire glisser son bord ou utiliser les flèches sur le séparateur. Double-cliquer ou appuyer sur Entrée pour revenir à la largeur d’origine. |
| Retrouver un fichier | Ouvrir la bibliothèque, puis `Ctrl+F`. La recherche accepte plusieurs mots et ignore les accents. Combiner favoris, source, type, format, playlist et dossier. |
| Créer ou modifier une playlist | Utiliser le bouton **+** de la rubrique Playlists ou ouvrir **Filtres et gestion** puis **Gérer les playlists**. Cliquer sur son nom affiche ses titres. Un même média peut être transféré vers une autre playlist. La suppression d’une playlist conserve les médias. |
| Ranger les fichiers | Créer un dossier depuis **+**, choisir les médias, vérifier la destination par type et confirmer les déplacements. Le menu reste disponible en navigation réduite. |
| Écouter ou regarder | Lancer le média depuis la liste ou la mosaïque. Réorganiser la file audio, basculer en mini-lecteur, reprendre un programme long ou lire une vidéo en plein écran. La touche `?` affiche les raccourcis vidéo. Le mode image dans l’image dépend de la prise en charge du navigateur intégré. |
| Choisir un média à convertir | Dans **Conversions → Nouvelle conversion**, combiner playlist, dossier, source et type avec quelques mots du titre ou de l’artiste. Appuyer sur Entrée s’il reste un seul résultat. Le menu d’un fichier permet aussi de passer directement aux réglages. |
| Extraire un MP3 d’une vidéo locale | Cliquer sur **Extraire l’audio**, choisir une vidéo, puis le format, la piste et le dossier. Kava vérifie la présence d’une piste audio avant de proposer une sortie. |
| Adapter une vidéo | Choisir un format et une qualité. **Copie rapide** change le conteneur sans réencoder les pistes compatibles. Utiliser les réglages avancés pour agir sur l’encodage. |
| Retrouver le résultat | Consulter **Conversions** pour ouvrir le dossier de sortie et, après indexation, lire le nouveau fichier. Kava numérote les copies par défaut. |
| Vérifier les outils | Dans **Réglages → Système et diagnostics**, consulter les versions, forcer une recherche, suivre ou annuler un transfert et activer les mises à jour en arrière-plan. |

</details>

**Mises à jour.** À l’ouverture, Kava vérifie si une mise à jour des outils est nécessaire. Après un contrôle réussi, la prochaine vérification de l’outil a lieu sept jours plus tard. Les nouvelles tâches utilisent la version activée en arrière-plan. Pour mettre à jour l’application elle-même, utilisez les [versions publiées](https://github.com/PierreTrehet/Kava/releases).

**Fichiers et dossiers.** Retirer un dossier de la bibliothèque laisse les fichiers sur le disque. La suppression de médias demande confirmation avant leur envoi à la Corbeille de Windows.

**Accès aux contenus.** Enregistrez uniquement les médias que vous avez le droit de télécharger. L’accès à un fichier peut dépendre de la plateforme, du pays et des droits associés au contenu.

## Développer

Prérequis conseillés sous Windows x64 avec [Tauri 2](https://v2.tauri.app/start/prerequisites/) et WebView2. Utiliser Node.js 24, npm, Rust stable et les outils C++ de Visual Studio. Les versions de dépendances résolues sont conservées dans `package-lock.json` et `src-tauri/Cargo.lock`.

À la racine du dépôt, installer les dépendances puis démarrer le mode navigateur.

```powershell
npm.cmd ci
npm.cmd run dev
```

L’interface de démonstration utilise des données fictives. Elle ne télécharge aucun média réel. Pour préparer les outils vérifiés puis lancer Tauri sur Windows, exécuter les commandes suivantes dans le même répertoire.

```powershell
npm.cmd run runtime:windows
npm.cmd run tauri -- dev
```

Les binaires multimédias ne sont pas suivis dans Git. Consulter le [guide Windows](docs/windows-packaging.md) pour isoler les essais du profil habituel et créer un installateur.

<details>
<summary><strong>Vérifier les changements</strong></summary>

| Commande | Ce qui est testé |
| --- | --- |
| `npm run lint` | Analyse statique du code TypeScript avec Oxlint |
| `npm test` | Historique, arrivées concurrentes, liens, catalogue de sources, playlists, filtres de conversion, langues, lecture et configuration des signatures |
| `npm run build` | Typage et génération de l’interface Vite |
| `npm run test:browser` | Interface complète, incidents, historique récent, alertes au collage, nouvelles tentatives, sélection sur 5 000 médias, préparation d’une conversion et lecture vidéo avec Playwright. Le pont Tauri est simulé. |
| `npm run test:languages` | 280 vues dans dix langues, dont la présentation de droite à gauche |
| `npm run test:desktop` | Lecture, transferts, restauration et conversions dans une fenêtre WebView2 de test avec les outils réels |
| `npm run test:chrome` | Création du ZIP, chargement dans Chromium, parcours clavier, choix des médias et remise au moteur de test |
| `npm run test:library` | Bibliothèque de 5 000 éléments, classement en lot, échecs d’enregistrement, recherche, changement de vue, formats de vignettes et reprise audio |
| `npm run test:audio` | IPC de mpv sous Windows avec sortie audio silencieuse et échantillons synthétiques |
| `npm run test:download` | yt-dlp, FFmpeg et FFprobe sous Windows sur un serveur temporaire limité à la boucle locale |
| `npm run test:platforms:offline` | Contrôle des exemples et des lecteurs intégrés avec le moteur local, sans requête réseau |
| `npm run preview:platforms` | Aperçu sur cet ordinateur avec contrôle réel des plateformes et téléchargements simulés |
| `npm run test:platforms` | Comparaison du catalogue au moteur local, lecture des incidents publics et test des formats des trois exemples, sans enregistrer les médias |
| `npm run test:sources` | Essai réseau facultatif sur [YouTube, X et Instagram](docs/ameliorations-kava.md#essais-sur-des-sources-publiques), sans cookies. Contrôle les fichiers, les vignettes et la lecture. |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | Tests Rust sans dépendance aux sites de diffusion |
| `npm audit` et `cargo audit` | Avis connus pour les dépendances verrouillées. Exécuter `cargo audit` depuis `src-tauri` avec cargo-audit installé. |

Les tests Windows qui utilisent les outils demandent d’abord `npm run runtime:windows`. Avant `test:desktop` ou `test:chrome`, lancer `npm run build` puis `cargo build --locked --manifest-path src-tauri/Cargo.toml`. Playwright utilise Edge pour les pages Windows et un profil Chromium isolé pour le panneau. Sous Linux, installer Chromium pour Playwright et FFmpeg pour les essais vidéo.

</details>

## Documentation

- [Panneau Chrome et connecteur Windows](docs/chrome.md)
- [Utilisation et compilation Android](docs/android.md)
- [Comparaison de l’interface et de la maquette](design-qa.md)
- [État des plateformes, limites et origine des logos](docs/plateformes.md)
- [Architecture et stockage](docs/architecture.md)
- [Préparation de Windows et mises à jour](docs/windows-packaging.md)
- [Résultats, limites et propositions pour la suite](docs/ameliorations-kava.md)

Le code de Kava est distribué sous [licence MIT](LICENSE). Les marques, logos et outils tiers conservent leurs licences respectives.
