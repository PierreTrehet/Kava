# Kava pour Chrome sur Windows x64

L’extension 1.1.1 nécessite Chrome 116 ou ultérieur et Kava 0.4.11 pour Windows x64. Télécharger [l’archive Chrome](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-Chrome-1.1.1.zip) et [un seul installateur Windows](https://github.com/PierreTrehet/Kava/releases/tag/v0.4.11). Pour une première installation, [enregistrer le connecteur](#installation-du-connecteur-et-dépannage) avant d’ouvrir le panneau.

## Utiliser Kava depuis Chrome

1. Dans Chrome, ouvrir `chrome://extensions`, activer le **Mode développeur**, choisir **Charger l’extension non empaquetée** et sélectionner le dossier `chrome` qui contient `manifest.json`. Conserver ce dossier en place. Épingler Kava depuis le menu Extensions. Si l’extension est déjà chargée, cliquer sur son bouton de rechargement après une mise à jour.
2. Ouvrir un onglet web puis cliquer sur l’icône Kava. Si Kava est fermé, le connecteur Windows le lance en arrière-plan sans ouvrir la fenêtre principale. **Kava connecté** indique que le moteur répond. La première analyse peut commencer immédiatement.
3. Pour afficher la fenêtre, cliquer sur **Kava connecté**, sur la feuille Kava près de l’horloge Windows (éventuellement dans les icônes masquées) ou sur le raccourci de la version reliée à Chrome. La même file de transferts reste disponible.

Quand Chrome a lancé Kava, fermer sa fenêtre la masque. Fermer Chrome laisse Kava terminer les transferts. Pour arrêter le moteur, faire un clic droit sur la feuille près de l’horloge et choisir **Quitter Kava**. En cas de transfert ou de conversion en cours, Kava demande confirmation. Un lancement classique depuis le raccourci, sans Kava en arrière-plan, conserve la fermeture habituelle. Aucun démarrage à l’ouverture de Windows ni tâche planifiée.

## Installation du connecteur et dépannage

1. Attendre la fin des transferts et quitter Kava, y compris via **Quitter Kava** si la feuille est visible près de l’horloge. Installer la [version Windows 0.4.11](https://github.com/PierreTrehet/Kava/releases/tag/v0.4.11). En cas de mise à jour, conserver le même format d’installation, EXE ou MSI. Fermer Kava si l’assistant vient de le lancer.
2. Extraire tout le ZIP vers un dossier permanent. Ouvrir PowerShell dans le dossier contenant `chrome` et `scripts`.
3. Exécuter **une seule** des commandes suivantes. Elles utilisent les emplacements par défaut des deux installateurs. Si Kava se trouve ailleurs, indiquer le chemin de `Kava.exe` dans les propriétés du raccourci Windows.

Avec l’assistant EXE installé pour l’utilisateur Windows

```powershell
.\scripts\connect-chrome.ps1 -KavaExe "$env:LOCALAPPDATA\Kava\Kava.exe"
```

Avec le MSI installé pour tous les utilisateurs

```powershell
.\scripts\connect-chrome.ps1 -KavaExe "$env:ProgramFiles\Kava\Kava.exe"
```

Le script affiche le chemin enregistré pour l’utilisateur Windows. [Charger ensuite le dossier `chrome` dans Chrome](#utiliser-kava-depuis-chrome). Répéter cette commande si l’exécutable change d’emplacement. Après une mise à jour, quitter l’ancien moteur, recharger **Kava pour Chrome** dans `chrome://extensions` et vérifier que la version affichée est **1.1.1**. Cliquer ensuite sur la feuille dans un onglet web. Un ancien moteur peut limiter la qualité au mode automatique ou refuser les collections.

En cas de message **Hors ligne**, vérifier que le raccourci utilisé et le connecteur désignent le même exécutable, puis cliquer sur **Réessayer**.

## Télécharger depuis un fil

- Cliquer sur Kava pour analyser les publications chargées de l’onglet actif. Les liens connus sont analysés dans Kava. Pour les fichiers directs et les lecteurs génériques, vérifier le domaine puis cliquer sur **Analyser** ou **Analyser les liens directs**.
- Sur X, ouvrir le fil puis choisir **Parcourir le fil**. Kava remonte au début de la conversation et fait défiler la page. La liste conserve les publications déjà vues, y compris celles que le site retire de la page. **Arrêter le défilement** laisse la page à sa position actuelle. À la fin du parcours automatique, le panneau tente de rétablir la position de départ.
- Les vidéos d’une même publication apparaissent séparément quand le moteur les distingue. Le panneau affiche la miniature et la durée lorsqu’elles sont disponibles. Cliquer sur la miniature, le titre ou la case pour sélectionner un média. **Tout sélectionner** coche jusqu’à 50 titres.
- **Format auto** privilégie la vidéo lorsqu’elle existe, et le MP3 pour une piste audio seule. Les deux menus en haut s’appliquent aux médias compatibles, y compris ceux qui arrivent pendant l’analyse. Les menus de chaque ligne permettent ensuite d’affiner le choix.
- **Vidéo** propose les hauteurs disponibles pour chaque titre. Si la hauteur groupée est absente, la ligne affiche la plus grande hauteur inférieure disponible ou, à défaut, la plus basse fournie. **Source** indique qu’aucune hauteur exploitable n’est annoncée. Pour un **MP3**, choisir le débit de sortie entre 96 et 320 kb/s ou garder le choix automatique. Un débit plus élevé ne rétablit pas les détails perdus dans l’original.
- Cliquer sur **Télécharger dans Kava**. La mention **Dans la file** confirme l’envoi. Suivre les transferts dans **Téléchargements**. Les fichiers terminés apparaissent dans **Bibliothèque**. Fermer le panneau laisse les téléchargements déjà transmis se poursuivre dans Kava.
- Après un défilement manuel ou l’ouverture de réponses masquées, cliquer sur **Actualiser**. Si Kava a redémarré, cette action réanalyse les liens en attente d’envoi. Vérifier à nouveau la sélection. Un nouveau clic sur l’icône démarre une nouvelle recherche dans l’onglet choisi. Les autorisations d’envoi expirent après une heure.

## Stories Instagram

- Ouvrir la story ou la collection **À la une**, puis cliquer sur la feuille Kava dans Chrome. Le panneau analyse la collection ouverte même si elle commence par une photo. Il ignore les collections voisines et les autres publications du profil. Ouvrir une story individuelle limite la recherche à cette story.
- Les vidéos compatibles apparaissent séparément, avec leur miniature verticale quand elle est disponible. Sélectionner les vidéos voulues puis choisir **Télécharger dans Kava**. Le panneau examine jusqu’à 100 entrées par collection. L’envoi reste limité à 50 titres à la fois. Chaque titre conserve son identifiant si la collection change d’ordre. Les photos et les vidéos signalées sans son exploitable sont exclues.
- Après un changement de story ou de collection dans le même onglet, cliquer sur **Actualiser**. Si l’accès est refusé, cliquer sur **Ouvrir Kava**, vérifier Instagram dans **Réglages → Comptes connectés** et choisir **Réessayer** dans le panneau.

## Portée et confidentialité

La détection repose sur les liens et lecteurs présents dans la page principale. Elle couvre notamment les publications X/Twitter, les Reels et publications vidéo Instagram, les stories individuelles, YouTube, TikTok, SoundCloud, Vimeo et les fichiers audio ou vidéo directs. Les suggestions affichées par le site peuvent faire partie des résultats. Vérifier la sélection avant l’envoi. Les réponses repliées, parties non chargées et lecteurs intégrés sans lien accessible peuvent manquer. Le parcours s’arrête après 100 déplacements, 300 liens distincts ou plusieurs passages en bas de page. Envoi par lots de 50 titres au maximum.

Le panneau ne demande aucun accès permanent à tous les sites. Il transmet les liens à Kava via [Native Messaging de Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging), puis Kava interroge les services concernés. Aucune importation des cookies Chrome. Une connexion dans Chrome ne vaut pas connexion dans Kava. En cas de besoin, utiliser **Réglages → Comptes connectés** dans Kava pour Instagram. Disponibilité, droits, région, protections et formats peuvent limiter les résultats. Utiliser uniquement les médias autorisés.

Les miniatures publiques sont chargées depuis les serveurs d’images reconnus, en HTTPS, sans identifiants ni adresse de la page en référence. L’image YouTube peut apparaître avant la fin de l’analyse. Pour les aperçus Instagram fournis par le moteur, les adresses temporaires restent dans Kava. Le panneau demande les images visibles via les identifiants temporaires de sélection. Kava ne suit aucune redirection et transmet uniquement des images JPEG, PNG ou WebP de 512 Kio maximum. Une icône remplace une miniature indisponible. Aucun fichier de miniature distinct n’est ajouté à la bibliothèque par l’extension.

## Déconnexion

Pour retirer la liaison, fermer Kava, supprimer l’extension dans Chrome puis exécuter `.\scripts\connect-chrome.ps1 -Disconnect`. Les médias et la bibliothèque restent en place. Le script gère uniquement le connecteur de l’utilisateur Windows dans `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.kava.desktop` et ses deux fichiers dans `%LOCALAPPDATA%\Kava\Chrome`.

## Tests depuis le dépôt source

- `node scripts/chrome-smoke.mjs` utilise Chrome for Testing installé avec Playwright et un profil temporaire. Il teste le panneau de 320 à 600 px, les images, les réglages par ligne et par lot, le défilement sur X, les collections Instagram, le changement de story, les doublons, la limite de 50 et la reconnexion avec un moteur simulé.
- `node scripts/chrome-smoke.mjs --native` requiert un profil Windows de test et un Kava de débogage enregistré par le script. Lancer cette copie avec `KAVA_TEST_DATA_DIR` et `WEBVIEW2_USER_DATA_FOLDER` absolus et isolés. Conserver ces variables pour Node et définir `KAVA_CHROME_TEST_CLIP` vers un court MP4 de test autorisé avec son. Le test utilise les binaires FFmpeg et FFprobe de `src-tauri/resources/bin/win-x64/`. Il vérifie cinq transferts sur la boucle locale, dont le deuxième élément d’un carrousel, un flux HLS en 360p avec audio, un MP3 à 192 kb/s et un MP3 direct réencodé à 96 kb/s. Il vérifie aussi le refus d’une qualité indisponible et d’un doublon. La version de diffusion refuse les liens de boucle locale.
- Ajouter `--cold` pour partir de Kava fermé avec un répertoire de données vierge. Le navigateur hérite des variables de test et lance le connecteur. Le test vérifie l’enregistrement de l’icône, l’unicité de la session et la poursuite du dernier transfert après fermeture de Chrome. Quitter la copie de test via l’icône de notification après l’essai.
