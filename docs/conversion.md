# Convertir ou déposer des médias sur Windows

## À partir de la bibliothèque

Dans Bibliothèque, sélectionnez des titres et choisissez **Convertir un lot**. Depuis **Conversions**, le même bouton ouvre la sélection de médias. Une piste classée dans plusieurs playlists apparaît dans chacune et se compte une seule fois dans le lot. La recherche accepte les mots du titre et des noms de ces playlists. Les filtres et la recherche conservent les cases déjà cochées. Au clavier, depuis la recherche, appuyez sur ↓ pour rejoindre les titres, puis sur Espace pour en sélectionner un. Les liens sans copie locale ne peuvent pas être convertis.

Ouvrez **Profils et taille cible**. Kava vérifie les pistes de chaque fichier avec FFprobe avant le lancement. Contrôlez les noms, les destinations, les tailles estimées et les éventuelles lignes exclues.

- **Pour téléphone** produit une vidéo MP4 H.264 jusqu’à 720p ou un fichier audio M4A, avec une piste AAC lorsqu’il y a du son. La vidéo muette reste muette. La compatibilité dépend du lecteur de destination.
- **Audio seul** extrait la piste audio par défaut en MP3 à 192 kb/s. La ligne d’une vidéo sans piste audio indique pourquoi elle sera ignorée.
- **Personnaliser le profil** permet de définir le format, la hauteur maximale et le débit audio. Nommez et enregistrez jusqu’à 24 profils sur ce PC. Le mode de conversion individuelle reste disponible pour changer de conteneur ou choisir d’autres paramètres.

Le bouton **Convertir** indique le nombre de sorties possibles. Les fichiers compatibles avancent même si une autre source est indisponible. Un refus à la mise en file laisse la ligne concernée visible. Rétablissez l’accès et utilisez **Réessayer les échecs**. Après le lancement, ouvrez l’historique et utilisez **Réessayer** sur le seul titre en échec. Si la source venait d’un dépôt externe, déposez de nouveau le fichier pour lui accorder l’accès.

La file transcode un fichier à la fois et conserve un historique. Vous pouvez annuler. La pause et la reprise d’un encodage interrompu ne sont pas disponibles. Les lots créent des copies. En cas de collision de noms, Kava ajoute un numéro au nouveau fichier et conserve les originaux et les sorties antérieures.

## Viser une taille maximale

Cochez **Taille maximale par fichier** puis indiquez une valeur de 0,1 à 100 000 Mo. Par exemple, 100 Mo correspondent à 100 000 000 octets **par fichier**. L’estimation s’appuie sur la durée et les débits. Kava prévoit une marge de 6 % et 64 Kio pour le conteneur et les métadonnées, ainsi qu’une demi-seconde pour l’arrondi de la durée. Une cible plus petite réduit le débit ou la définition. Certains enregistrements longs nécessitent d’augmenter la taille demandée. Sans durée connue, retirez la limite.

Quand une cible est fixée, FFmpeg encode la vidéo en [deux passes](https://ffmpeg.org/ffmpeg.html). La taille reste indicative, en particulier si le média contient une grande pochette, des sous-titres ou d’autres métadonnées. Kava mesure le fichier terminé. Un dépassement déclenche une alerte et reste indiqué dans l’historique. Avant de partager une copie reconnue depuis Kava, vérifiez la taille réelle dans le récapitulatif. Le téléphone ne reçoit aucun paramètre de conversion.

## Déposer depuis l’Explorateur

Utilisez la fenêtre principale de Kava avec WebView2 à jour. Fermez les boîtes de dialogue. Déposez les fichiers ou un dossier sur la fenêtre. Un dossier, les fichiers déjà connus, les doublons et les éléments ignorés sont signalés séparément. Décochez les titres à écarter puis choisissez l’action.

| Action | Effet |
| --- | --- |
| **Lire sans importer** | Remplace la file de lecture par la sélection temporaire. Les médias restent à leur emplacement. Le glisser interne et Alt + ↑ ou Alt + ↓ continuent de déplacer un titre à venir. |
| **Ajouter à la bibliothèque** | Copie les nouveaux fichiers dans les dossiers audio et vidéo configurés sur le PC. Vérifiez le poids et les chemins avant de confirmer. Kava contrôle l’espace disponible puis la copie. |
| **Convertir** | Ouvre la préparation du lot. Seules les copies demandées rejoignent les dossiers de Kava. |
| **Annuler** | Ferme l’aperçu sans importer de fichier ni lancer de tâche. |

Un dépôt se limite à 200 entrées initiales et 200 médias candidats, à huit niveaux de profondeur et à 5 000 entrées parcourues. Scindez un grand dossier si Kava indique une sélection tronquée. Les chemins réseau ou virtuels, les renvois vers d’autres dossiers, les fichiers à récupérer depuis le nuage, les playlists et les fichiers dont les pistes ne sont pas reconnues sont exclus.

L’application conserve le glisser HTML de la file. Pour les dépôts, elle s’appuie sur les [objets fournis par WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2webmessagereceivedeventargs2) et leurs [chemins de fichiers](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2file). Le dialogue ne peut autoriser que des identifiants de la sélection vérifiée. Aucun chemin tapé ni dossier entier ne devient une autorisation de lecture. Un aperçu ou une préparation de lot en attente expire après 20 minutes. La lecture garde les sources nécessaires à la file. Une conversion lancée garde son fichier ouvert jusqu’à la fin de la tâche. Comme pour les autres titres, WebView2 peut lire le chemin exact d’un média ouvert jusqu’à la fermeture de l’application.

## Vérifier localement

Ces parcours concernent l’outil de conversion Windows. Android utilise ses propres options d’enregistrement à l’étape du transfert. Aucune synchronisation n’est déclenchée par la conversion.

Depuis le dépôt sur Windows, préparez les outils indiqués dans [AGENTS.md](../AGENTS.md), puis exécutez les commandes suivantes. Les essais WebView2 utilisent exclusivement un exécutable de débogage récent, une base isolée et des médias de synthèse. Ils simulent le dépôt via Chromium et ne déplacent aucun fichier personnel.

```powershell
node --test scripts/conversion-batch.test.mjs scripts/conversion-drop.test.mjs
npm.cmd run build
node scripts/conversion-batch-ui.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml dropped::
cargo build --locked --manifest-path src-tauri/Cargo.toml
node scripts/windows-conversions.mjs
```
