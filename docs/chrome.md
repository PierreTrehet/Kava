# Kava pour Chrome sur Windows x64

Ce guide décrit le panneau **1.2.1** et **Kava Windows 0.5.4**. Il faut Chrome 116 ou ultérieur. Le connecteur s’installe sur PC. Le téléphone Android peut recevoir une sélection préparée sur ce PC.

Les paquets publiés sont indiqués dans les [versions de Kava](https://github.com/PierreTrehet/Kava/releases). Le [ZIP 1.1.1 de la version 0.4.11](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-Chrome-1.1.1.zip) correspond à l’ancienne édition. Pour le panneau 1.2.1, utiliser **Dossier de l’extension** après avoir cliqué sur **Relier** dans Kava 0.5.4. L’archive `Kava-Chrome-1.2.1.zip` fournit le même panneau dans le dossier `chrome`, un guide de démarrage `INSTALLATION.txt` et le script de dépannage. Charger un seul dossier contenant `manifest.json`. Pour une mise à jour au même emplacement, actualiser l’extension dans `chrome://extensions`.

## Installation du connecteur et dépannage

1. Ouvrir la copie de Kava à utiliser sur ce PC. Dans **Réglages → Transferts → Chrome**, cliquer sur **Relier**. Le connecteur et le dossier du panneau sont préparés pour l’utilisateur Windows actuel. Aucune commande PowerShell n’est nécessaire.
2. Cliquer sur **Dossier de l’extension**. Dans Chrome, ouvrir `chrome://extensions`, activer le **Mode développeur**, choisir **Charger l’extension non empaquetée** et indiquer le dossier ouvert par Kava. Il contient `manifest.json`. Le conserver en place. Épingler Kava depuis le menu Extensions.
3. Ouvrir une page Web puis cliquer sur la feuille Kava. Revenir à **Réglages → Transferts → Chrome → Tester**. Le bilan montre le chemin de cette installation, les versions de Kava, du panneau détecté, du paquet inclus et des outils yt-dlp, FFmpeg et FFprobe.

| Message | Action |
| --- | --- |
| Connecteur introuvable | Choisir **Relier** dans l’installation Windows voulue. |
| Chrome pointe vers une autre copie de Kava | Vérifier le chemin de la copie ouverte puis cliquer sur **Relier cette copie**. Kava sauvegarde la liaison précédente. Dans Chrome, cliquer sur **Réessayer**. Si l’ancienne copie est toujours ouverte et occupe le connecteur, la quitter depuis la feuille près de l’horloge. |
| Un autre connecteur est enregistré | Kava laisse sa configuration intacte. Vérifier l’installation utilisée. |
| Panneau non détecté | Charger ou recharger l’extension, cliquer sur la feuille dans un onglet Web puis tester de nouveau. Kava repère un contact récent sans lire le profil Chrome. |
| Versions différentes ou mode limité | Mettre à jour Kava avec le même type d’installateur, EXE ou MSI. Choisir **Relier**, puis recharger le panneau dans Chrome. Si le dossier a changé, charger celui fourni par la nouvelle copie de Kava. |
| Moteur incomplet | Vérifier les outils dans les réglages de maintenance de Kava. La mise à jour du moteur et celle de l’application sont distinctes. |

Dans le panneau, le bouton des réglages ouvre **Versions et diagnostic**. Le rapport affiche les versions, l’étape et la cause connue ou incertaine. Il ne contient ni lien, ni chemin personnel, ni identifiant. Le bouton **Copier le diagnostic** est facultatif.

### Installation manuelle

Quitter Kava, extraire l’archive compatible dans un dossier permanent puis lancer PowerShell 7 dans le dossier qui contient `chrome` et `scripts`. Si Windows interdit l’exécution des scripts, utiliser **Relier** dans Kava. Selon l’installation, utiliser **une seule** des commandes suivantes.

Pour l’installation EXE par utilisateur Windows

```powershell
.\scripts\connect-chrome.ps1 -KavaExe "$env:LOCALAPPDATA\Kava\Kava.exe"
```

Pour une installation MSI dans Program Files

```powershell
.\scripts\connect-chrome.ps1 -KavaExe "$env:ProgramFiles\Kava\Kava.exe"
```

Si nécessaire, reprendre le chemin de `Kava.exe` dans les propriétés du raccourci. Charger le dossier `chrome` de l’archive dans `chrome://extensions`. Après un déplacement de Kava, répéter l’enregistrement avec le nouveau chemin.

## Utiliser Kava depuis Chrome

Dans **X installé comme application Chrome**, ouvrir le menu des extensions et cliquer sur **Kava pour Chrome**. Si la fenêtre ne prend pas en charge le panneau latéral, une fenêtre Kava séparée propose les mêmes commandes. Un deuxième clic la remet au premier plan, même si elle était réduite. Le fil reste dans sa fenêtre d’origine.

L’analyse porte sur la page où le clic a eu lieu. Un changement de page la suspend. Fermer la fenêtre Kava conserve le suivi des envois pour cette fenêtre source. Fermer l’onglet d’origine ferme aussi la fenêtre Kava. Les titres déjà envoyés au PC sont conservés. Dans un onglet Chrome classique, Kava continue à privilégier le panneau latéral.

- Cliquer sur la feuille pour examiner l’onglet actif, ou faire un clic droit sur une vidéo, un audio ou un lien et choisir **Ajouter à Kava…**. Le résultat ciblé est signalé quand Chrome le rend accessible. Le clic ne lance aucun transfert.
- Si Kava est fermé, cette action peut démarrer le moteur Windows en arrière-plan. **Kava connecté**, la feuille près de l’horloge et le raccourci de l’installation reliée ouvrent la même file de transferts.
- Après un lancement par Chrome, fermer la fenêtre la masque. Fermer Chrome laisse les transferts continuer. Pour arrêter le moteur, faire un clic droit sur la feuille près de l’horloge et choisir **Quitter Kava**. Une confirmation apparaît si un transfert ou une conversion est en cours. Un lancement classique depuis le raccourci conserve la fermeture habituelle.
- Un changement d’onglet ou de page suspend la recherche. Cliquer de nouveau sur la feuille pour examiner le nouvel onglet. Sur une page restée ouverte, **Actualiser** prend en compte les nouveaux résultats. Les autorisations d’envoi d’un média expirent après une heure ou au redémarrage de Kava.

### Trouver un lecteur ou un flux

Les liens reconnus et les publications vidéo peuvent être analysés dès l’ouverture du panneau. Pour un lecteur générique ou un fichier direct, vérifier le domaine puis choisir **Analyser**, **Analyser les liens directs** ou **Analyser cette page dans Kava**. Les lecteurs visibles, la piste active, les autres sources du même lecteur et les suggestions de métadonnées sont distingués. Si plusieurs lecteurs utilisent le même fichier, leurs numéros restent visibles sur une seule ligne. Pendant les 30 premières secondes, une nouvelle source ajoutée à la page peut apparaître automatiquement.

Si Kava ne distingue pas les lecteurs, déplier **Lecteurs et flux de cet onglet**. Choisir **Garder la page dans la bibliothèque** ou, pour une page HTTPS publique, **Garder la page sur le PC et la proposer au téléphone**. Ces deux commandes enregistrent la page entière. La lecture reste liée à ce que la source permet. Le téléphone associé peut accepter le lien et, si elle existe, la copie vérifiée sur le PC.

Certains sites numérotent les lecteurs HTML5 selon leur emplacement dans la page. Pour ces lecteurs, Kava vérifie à nouveau la source avant l’aperçu, la lecture et la copie. Après un changement d’ordre, le titre suit sa source si elle reste unique. Si elle disparaît ou devient ambiguë, actualiser le panneau ou utiliser **Réparer le lien** dans la bibliothèque. Une adresse identique dont le serveur change le contenu peut rester indiscernable.

Dans **Lecteurs et flux de cet onglet**, cliquer sur **Repérer pendant la lecture** puis lancer la vidéo ou l’audio. Pendant 30 secondes, le panneau recherche les nouveaux fichiers et manifestes visibles dans les informations de chargement de ce document. Il regroupe les variantes identifiables et écarte les fragments connus. Pour inclure un domaine supplémentaire ou examiner un lecteur intégré sur un autre site, cliquer sur le bouton qui nomme ce domaine. Un refus laisse les autres résultats disponibles. Un accès demandé par Kava pour un lecteur externe est retiré à la fin du dernier examen de ce domaine. Les autorisations déjà présentes restent en place. Si le panneau est fermé pendant la demande d’autorisation, le connecteur surveille uniquement la réponse de Chrome pour retirer un éventuel accord tardif. **Arrêter**, fermer le panneau ou quitter la page met fin à la recherche.

Si plusieurs lecteurs sont visibles et qu’une piste utilise une adresse temporaire, leur ordre peut différer entre Chrome et le PC. Choisir **Analyser cette page dans Kava**. Vérifier les titres et les aperçus muets disponibles, puis cocher la bonne piste. Si l’identification reste incertaine, ouvrir le média seul ou garder sa page. Les adresses temporaires des lecteurs restent dans l’onglet.

Pour les manifestes compatibles, le PC distingue HLS, DASH, direct et source protégée. Les variantes audio et vidéo HLS sont examinées dans des limites de taille, de durée et de nombre. Un direct, une protection ou un manifeste incomplet peut empêcher le transfert.

### Télécharger depuis un fil

- Sur X, le menu **Ajouter à Kava…** d’un lien ou d’un lecteur identifiable marque la publication ciblée par **Clic droit**. Les vidéos du même post restent sélectionnables séparément.
- Sur X, choisir **Cette publication**, **Même auteur**, **Fil chargé** ou **Tout ce qui est détecté**. Les suggestions sont repérées séparément. Un auteur incertain ne rejoint pas automatiquement le filtre par auteur. Déplier les réponses voulues sur le site, puis actualiser.
- **Parcourir le fil** démarre le défilement. Le panneau conserve les publications déjà vues même quand le site les retire de la page. **Arrêter** conserve la position courante. À la fin du parcours automatique, Kava tente de rétablir la position initiale. La recherche s’arrête après 100 déplacements, 300 liens distincts ou plusieurs passages en bas de page.
- Les vidéos d’une même publication ont chacune leur case et leur numéro. **Aperçu muet** demande au PC un court extrait compatible. Il apparaît près du titre. Fermer l’aperçu ramène au même endroit. Aucun chargement de vidéo au survol et aucun ajout à la bibliothèque.
- Rechercher un titre ou un auteur, puis filtrer les vidéos d’une minute au plus, les médias avec son, les indisponibles ou les titres sélectionnés. **Sélectionner les visibles** tient compte des cases déjà cochées, y compris celles masquées, dans la limite de 50 titres par envoi. Tab parcourt les commandes. Espace change une case. Les flèches modifient le choix d’un menu.

### Stories Instagram

Ouvrir une story individuelle ou une collection **À la une**. Seule la story ou la collection ouverte est examinée, y compris si la première image est une photo. Les collections voisines restent de côté. Les photos et les vidéos signalées sans son exploitable sont exclues. Jusqu’à 100 entrées par collection peuvent être examinées. Chaque vidéo envoyée crée un transfert indépendant.

Après un changement de story ou de collection, cliquer sur **Actualiser**. Le PC peut être connecté alors que la session Instagram doit être renouvelée. Choisir **Connecter Instagram** dans le panneau, terminer la connexion dans Kava, puis **Reprendre la sélection**. Kava compare les identifiants des vidéos encore disponibles. Une nouvelle story ne remplace jamais un titre disparu dans la sélection.

## Vérifier la sélection et choisir la destination

Le titre, l’image et la case permettent de sélectionner le média. Les deux menus groupés règlent les lignes visibles. Les menus de chaque titre permettent un choix manuel. Le résumé au-dessus de **Envoyer dans Kava** indique le nombre de choix masqués, les exceptions et les tailles connues ou manquantes. Cliquer dessus pour retrouver chaque titre.

- **Format auto** privilégie la vidéo lorsqu’elle existe et le MP3 pour une source audio seule. Pour une vidéo, le panneau distingue la hauteur souhaitée et la piste retenue. Par exemple, **Cible 720p · source 360p** indique la hauteur réellement offerte. Le seul format disponible peut dépasser la cible. Une valeur inconnue reste **À vérifier**. Les langues disponibles et l’absence de son sont indiquées quand le moteur le permet.
- **Destination** propose les profils du PC, la règle de repli, la playlist et les dossiers vidéo et audio. Le mode **Me laisser choisir** bloque une cible absente jusqu’à correction. Choisir un profil préremplit les réglages. Un profil audio d’origine demande une piste audio indépendante. Si elle manque, choisir un autre format. **Appliquer** ne lance aucun transfert. **Annuler** conserve les choix précédents.
- Un dossier est une destination physique. Une playlist classe les titres. Un lot mixte peut utiliser deux dossiers. Le PC contrôle aussi l’espace nécessaire aux fichiers temporaires et à l’assemblage. En cas de manque d’espace, réduire la qualité ou changer de dossier.
- Si le média existe dans Kava, utiliser **Lire ma copie**, **Classer la copie** ou **Autre version**. Pour classer une copie, choisir d’abord la playlist dans les réglages. Un fichier supprimé ne suffit pas à bloquer un nouvel envoi.

**Coller ou importer une liste** accepte une adresse publique par ligne ou un fichier texte de 1 Mo maximum. Vérifier les lignes répétées, invalides, privées ou temporaires, puis analyser un groupe. Les adresses de boucle locale ou de réseau interne et les liens avec des paramètres d’accès sont écartés. Chaque groupe de 50 liens au plus se confirme séparément. Les erreurs se copient volontairement par numéro de ligne, sans les adresses.

Le menu de langue affiche le nom de la piste et son code, par exemple **Espagnol (es)**. Kava conserve le code exact pour l’analyse. Le récapitulatif rappelle les choix manuels et les éléments masqués par les filtres.

### Trois actions avant l’envoi

| Choix | Effet après **Envoyer dans Kava** |
| --- | --- |
| Télécharger | Ajoute chaque titre à **Transferts**. Le reçu distingue les opérations en attente, terminées, déjà présentes et à reprendre. **Voir ces transferts** ouvre uniquement les tâches de ce lot. La vérification du fichier publié peut préciser la qualité, le débit et le son. Les détails du transfert dans Kava permettent de comparer le choix manuel, la piste trouvée et le résultat après redémarrage. |
| Ajouter à la bibliothèque | Conserve la page stable et les informations autorisées sur le PC sans télécharger le média. **Playlist** ouvre le classement sans proposer de dossier ni de qualité. Lire en ligne ou garder une copie hors connexion plus tard si la source le permet. Une fiche peut rester disponible même quand son flux ne l’est plus. |
| Ajouter à ma liste mobile | Ajoute les liens au PC puis prépare le lot pour un téléphone associé. Le PC reste responsable de la remise. Le panneau indique s’il faut associer un premier téléphone dans **Mes appareils** ou choisir le destinataire sur le PC dans **Mes appareils → Échanges**. Une proposition sans destinataire reste à affecter après l’association. Le téléphone choisit le lien et, si disponible, la copie terminée. Le reçu indique l’attente, l’acceptation, la réception ou le refus. Le compteur **1 / 3** indique que le téléphone a confirmé un seul titre du lot. **Révoquer** arrête une remise encore en attente ou acceptée. |

Une fois la sélection prise en charge sur Windows, fermer le panneau ne l’annule pas. Pour la retrouver après fermeture complète de Chrome, consulter **Mes appareils → Échanges** dans Kava. Après un redémarrage, ouvrir la fenêtre Kava pour [rétablir le partage avec les téléphones mémorisés](appareils.md#retrouver-le-pc-à-louverture-de-kava). Le démarrage en arrière-plan par Chrome attend cette ouverture. Sur Android, les numéros aident à distinguer les titres identiques. Le menu d’une ligne reste associé à l’envoi initial. Choisir **Recevoir 1 sur 2** clôt cet envoi après la réception d’un seul titre. Préparer un nouvel envoi pour le titre restant.

Pour lire un lien enregistré, ouvrir sa fiche dans la bibliothèque Windows. Kava recherche les pistes à chaque lecture. Il peut synchroniser le son et l’image fournis séparément par une vidéo à la demande compatible. La mise en mémoire tampon reste temporaire. Si la fiche existe déjà, il suffit de la rouvrir après la mise à jour du PC.

Avec Kava 0.5.4 sur les deux appareils et [**Streaming → Toute la bibliothèque**](appareils.md#lire-un-lien-enregistré-sur-lautre-appareil) actif pour le téléphone, **Ajouter à la bibliothèque** rend aussi les liens compatibles visibles sur Android dans **Bibliothèque → PC uniquement**. Le PC reste connecté, le téléphone lit la vidéo ou le morceau sur Internet. **Envoyer au téléphone** sert à conserver une référence sur Android même après la déconnexion.

Après un téléchargement sur PC, choisir **Ajouter à ma liste mobile** ou **Ajouter à la bibliothèque**, puis cocher de nouveau le titre et confirmer l’envoi. Dans **Télécharger**, la case de la version déjà envoyée reste désactivée. Pour télécharger une autre qualité une fois la copie disponible, cliquer sur **Autre version** puis vérifier la qualité et la langue. Le choix audio ou vidéo reste indépendant.

Le service d’arrière-plan de l’extension transmet le lot au PC et mémorise le reçu, même si le panneau se ferme pendant la réponse. Rouvrez Kava depuis la feuille dans la même fenêtre Chrome pour le retrouver sans répéter l’envoi. Les six derniers identifiants, leur type et leur nombre de titres restent en mémoire pendant cette session de fenêtre. Fermer la fenêtre retire ces raccourcis. Les transferts acceptés continuent sur le PC, qui conserve jusqu’à 24 reçus. Les propositions au téléphone restent accessibles dans **Mes appareils → Échanges**. Retirer, remplacer ou masquer une page sur le PC annule la proposition encore en cours. Pour la renouveler, sélectionner les titres de nouveau.

Un fichier temporaire ou une progression à 100 % ne suffit pas à déclarer le titre terminé.

## Portée et confidentialité

Utiliser uniquement des médias autorisés. Une analyse réussie ne garantit pas l’accès ultérieur. Le contenu, les droits, la région, le réseau et le service peuvent limiter la lecture ou l’enregistrement.

Le panneau utilise l’accès ponctuel à l’onglet choisi et les permissions demandées par domaine. Le clic vise le document affiché à cet instant. Si la page change pendant l’ouverture du panneau, recliquez sur la feuille. Si le lecteur d’un site générique change de source et que l’ancienne n’est plus proposée, vérifiez le nouveau choix avant de le cocher. Il ne surveille pas le trafic général du navigateur. Les liens sont examinés par le moteur Windows via [Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). Une connexion dans Chrome ne vaut pas connexion dans Kava. Aucun import de cookies Chrome. Le panneau reçoit des noms et des identifiants temporaires de destination. Les chemins privés restent sur le PC.

Les miniatures publiques proviennent de serveurs d’images reconnus, en HTTPS, sans identifiants ni référence à la page. Pour les miniatures Instagram, le PC conserve les adresses temporaires et peut transmettre une image JPEG, PNG ou WebP de 512 Kio maximum. Une icône remplace les images indisponibles. Un aperçu vidéo est généré en mémoire, sans piste audio.

## Déconnexion avant désinstallation

Avant de supprimer ou de déplacer cette copie de Kava, attendre la fin des transferts puis choisir **Réglages → Transferts → Chrome → Déconnecter**. Confirmer le retrait. La liaison précédente est rétablie si elle appartient au même connecteur et si son exécutable existe encore. En installation manuelle, quitter Kava puis exécuter `.\scripts\connect-chrome.ps1 -Disconnect`.

La liaison concerne uniquement l’utilisateur Windows courant, la valeur du connecteur `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.kava.desktop` et ses fichiers sous `%LOCALAPPDATA%\Kava\Chrome`. Les dossiers de médias, la bibliothèque et le profil Chrome sont conservés. Pour supprimer aussi le panneau, le retirer dans `chrome://extensions`. Le programme de désinstallation Windows n’exécute pas ce détachement à votre place.

## Tests depuis le dépôt source

Le [test de liaison Windows et Android](appareils.md) accepte l’option `-Chrome`. Sur émulateur dédié, elle déclenche la première proposition depuis le panneau Chromium, passe par le moteur Windows et vérifie le reçu du téléphone après une copie interrompue puis reprise. Le branchement de test vers l’entrée standard de Kava évite de modifier l’enregistrement du navigateur personnel.

Depuis la racine, après installation des dépendances et préparation des outils Windows

```powershell
node --test scripts/chrome-selection.test.mjs
node scripts/chrome-connector.mjs
node scripts/chrome-settings.mjs
node scripts/chrome-smoke.mjs
node scripts/chrome-app.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml chrome::
cargo test --locked --manifest-path src-tauri/Cargo.toml online::
cargo build --locked --manifest-path src-tauri/Cargo.toml
node --test scripts/chrome-host.test.mjs scripts/chrome-selection.test.mjs
npm.cmd run test:chrome
```

- `npm.cmd run test:chrome` crée le ZIP, compare chaque fichier avec les sources et charge le panneau extrait dans un profil Chromium isolé. Il contrôle l’identifiant, les actions et l’absence d’accès permanent aux sites à l’installation. Il exécute ensuite les parcours simulés et `--native-isolated` à partir de copies du panneau extrait, redirigées vers l’hôte de test.
- `node scripts/chrome-smoke.mjs --accessibility` contrôle les intitulés dans l’arbre d’accessibilité de Chromium, l’ordre du focus, la sélection au clavier de vidéos homonymes, la qualité par titre et le retour au panneau. Le test vérifie aussi la largeur de 320 px et l’agrandissement du texte. L’envoi mobile y est simulé. Pour vérifier la remise réelle à un émulateur, suivre le [parcours avec le PC](appareils.md).
- Le test du script PowerShell substitue des fichiers aux opérations sur le registre. Le test des réglages utilise un pont Tauri simulé et les dix traductions de l’application.
- Le test principal ouvre le panneau dans Chromium avec Playwright et un profil temporaire. Les pages et les réponses du moteur sont synthétiques. Il couvre notamment le clavier, les largeurs de 320 à 600 px, les cadres externes, l’arrêt de l’observation, X, Instagram, les profils, la conservation des choix entre filtres, les reçus et les groupes de 50 puis 4 liens. Le mode `--workflows` rejoue les parcours du protocole 2. Le mode `--transitions` vérifie une navigation avant l’analyse, un retrait d’accès, le changement d’une source et plusieurs fermetures ou réouvertures pendant un envoi. L’essai de fermeture demande [l’API de fermeture du panneau](https://developer.chrome.com/docs/extensions/reference/api/sidePanel#method-close) dans le navigateur de test. La version distribuée ne dépend pas de cette méthode.
- `--native-isolated` lance une copie debug de Kava en arrière-plan dans un répertoire neuf sous `target/livraisons/test-chrome-natif/`. Le navigateur de test dirige les messages vers le véritable protocole d’entrée et de sortie de l’exécutable, sans enregistrer l’application dans le registre. Le test exige FFmpeg, FFprobe et yt-dlp dans `src-tauri/resources/bin/win-x64/`. Il génère ses médias sur la boucle locale et vérifie MP4, MP3, HLS, DASH, les reçus, la sélection du deuxième élément, les destinations, l’aperçu muet et la conservation de la fiche après redémarrage. Le dernier envoi attend la fermeture du navigateur de test avant de recevoir le fichier.
- Pour vérifier aussi l’enregistrement natif par Chrome, réserver `--native` à un **profil Windows de test** avec une copie debug enregistrée. Définir `KAVA_TEST_DATA_DIR` et `WEBVIEW2_USER_DATA_FOLDER` sur des dossiers absolus isolés, ainsi que `KAVA_CHROME_TEST_CLIP` sur un court MP4 autorisé avec son. Ajouter `--cold` pour un départ à froid avec un profil neuf. Quitter ensuite la copie de test via la feuille près de l’horloge. Le mode de diffusion refuse les adresses de boucle locale.
