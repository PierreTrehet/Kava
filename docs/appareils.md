# Mes appareils

Kava Windows et Kava Android communiquent directement sur un réseau privé. Le PC peut être connecté par câble et le téléphone en Wi-Fi. La liaison ne nécessite ni compte Kava ni accès à Internet. Ouvrir une page en ligne ou télécharger un contenu depuis son site d’origine nécessite la connexion habituelle à ce site.

## Relier le téléphone

1. Dans **Réglages → Mes appareils** sur le PC, vérifiez l’adresse proposée. Kava privilégie le Wi-Fi ou l’Ethernet du réseau privé. Une adresse marquée **Réseau virtuel** peut être inaccessible depuis le téléphone, même si les deux appareils utilisent la même box. Cliquez sur **Activer et afficher le QR**. Si le partage est déjà actif, utilisez **Afficher le QR**.
2. Sur le téléphone, ouvrez **Réglages → Mon PC → Liaison**. Donnez un nom reconnaissable au téléphone. Choisissez si la liaison doit être mémorisée, puis **Scanner le QR du PC**. Cadrez le QR dans Kava. L’invitation est valable deux minutes et pour un seul appareil.
3. Vérifiez le nom du téléphone et comparez les huit caractères du code affiché sur les deux écrans, lettres comprises. S’ils correspondent, choisissez **Même code** sur le téléphone et **Même code, autoriser** sur le PC. En cas de doute, refusez. Le premier catalogue est vide.
4. Pour associer un autre téléphone, générez un nouveau QR. Dans les vues d’envoi, de streaming, d’accès et d’échanges du PC, vérifiez le destinataire sélectionné avant de confirmer.

Si un autre scanner affiche du texte commençant par `KAVA1`, ouvrez le scanner intégré à Kava Android. Ce texte contient les données de l’invitation. Gardez-le privé.

Sans caméra, ouvrez **Saisie manuelle sans caméra** sous le QR et **Saisir les codes sans caméra** sur Android. Recopiez l’adresse avec le port, les 24 caractères de l’empreinte et le code unique à huit chiffres. Utilisez **Vérifier les codes**, puis comparez le nouveau code sur les deux écrans comme à l’étape 3. En cas d’expiration, renouvelez l’invitation et recommencez.

**Gardez le QR et les codes pour vous.** Les deux applications utilisent HTTPS. Android vérifie le certificat du PC à partir du QR ou de l’empreinte saisie, puis mémorise son empreinte complète pour les reconnexions. La clé privée du PC reste protégée par Windows. Les identifiants de liaison mémorisés sur Android sont protégés avec le magasin de clés du téléphone.

## Retrouver le PC à l’ouverture de Kava

Avec au moins un téléphone mémorisé, **Activer le partage à l’ouverture de Kava** est coché par défaut dans **Réglages → Mes appareils → Appareils** sur Windows. Ouvrez Kava sur le PC et sur le téléphone. Android peut se reconnecter avec l’option **Reconnexion automatique**. Les autorisations, les exclusions et les sélections restent les mêmes. Aucun nouveau QR n’est nécessaire.

- Fermer puis rouvrir Kava sur le PC rétablit le partage. Un lancement en arrière-plan par Chrome attend l’ouverture de la fenêtre Kava. Une liaison temporaire seule ne démarre rien.
- Pour garder la session actuelle et démarrer manuellement la prochaine fois, décochez la case. **Arrêter**, dans Kava ou près de l’horloge Windows, coupe la session et décoche la case. Cochez-la à nouveau pour les ouvertures suivantes.
- Si le Wi-Fi arrive après Kava, le PC attend le réseau mémorisé. Lors de la première ouverture après la mise à niveau depuis 0.5.3, Kava privilégie un réseau Wi-Fi ou Ethernet identifié par Windows avec une adresse IPv4 privée. Par la suite, un changement de réseau ou une interface virtuelle demande un choix manuel. Utilisez **Activer le partage local** sur le réseau voulu.

## Lire en streaming sur l’autre appareil

Installez Kava 0.5.4 sur les deux appareils. Gardez le partage du PC actif et les deux appareils sur le même réseau privé. Une association mémorisée reste valable après la mise à jour.

Le mode **Toute la bibliothèque** est proposé par défaut pour un nouveau partage. Une fois autorisé, il inclut les fichiers audio et vidéo locaux et les liens publics compatibles, y compris les ajouts futurs. Décochez les titres à exclure. Les transferts inachevés, les fichiers inaccessibles et les titres de l’autre appareil restent hors du partage. L’association seule ne rend aucun titre accessible.

Kava conserve le mode et les exclusions de chaque appareil lors de la mise à jour. Avec **Ma sélection**, cochez les titres ou playlists à partager. Pour inclure tous les ajouts futurs, passez à **Toute la bibliothèque** et confirmez la modification.

| Origine du titre | Sur l’appareil qui partage | Sur l’appareil qui lit |
| --- | --- | --- |
| PC | Dans **Mes appareils → Streaming**, choisissez le téléphone, puis **Toute la bibliothèque** et **Autoriser le streaming** ou **Mettre à jour le streaming**. Depuis **Envoyer**, **Lire sans copier** reprend votre sélection. | Sur Android, ouvrez **Bibliothèque → PC uniquement** et touchez le titre. |
| Téléphone | Dans **Réglages → Mon PC → Streaming**, choisissez **Toute la bibliothèque** et touchez **Partager** ou **Appliquer**. **Enregistrer** seul mémorise un choix sans le diffuser. | Sur Windows, ouvrez **Bibliothèque → Téléphone uniquement** et cliquez sur **Lire**. |

**Tout** réunit les médias habituels et les titres disponibles à distance. **Sur ce téléphone** ou **Sur ce PC** limite la liste aux fichiers de l’appareil. Kava privilégie la copie locale vérifiée, y compris après un envoi ponctuel. Une référence de copie ne rouvre aucun droit d’accès. Un nom identique ne suffit pas à masquer un autre fichier. Les filtres d’emplacement disparaissent lorsque Kava perd la liaison. Les filtres audio et vidéo et la recherche restent utilisables.

La sélection seule ne lance aucune lecture. Le lecteur peut demander des portions du fichier pour commencer, avancer ou revenir en arrière. Il n’ajoute ni fichier ni transfert à la bibliothèque de destination. La lecture dépend des formats pris en charge par cet appareil.

### Lire un lien enregistré sur l’autre appareil

1. Sur le PC, enregistrez une vidéo ou un morceau avec **Ajouter à la bibliothèque**, depuis Kava ou son extension Chrome. Avec **Toute la bibliothèque** actif pour ce téléphone, les liens compatibles déjà enregistrés et les nouveaux ajouts sont inclus.
2. Dans la **Bibliothèque** Android, choisissez **PC uniquement** ou **Tout**. Touchez le titre pour le lire. Si la même page et le même lecteur sont déjà enregistrés sur le téléphone, retrouvez le titre dans **Tout**.
3. Pour faire l’inverse, partagez les liens du téléphone dans **Streaming** et ouvrez **Téléphone uniquement** sur le PC.

Le Wi-Fi relie les deux appareils. Pour un lien, l’appareil qui lit ouvre la source sur Internet avec ses propres accès. Kava conserve le choix du lecteur sur les pages à plusieurs vidéos. Les adresses privées et les flux temporaires sont exclus. La lecture dépend de la disponibilité de la page et des formats proposés par le site. Avec une ancienne version de Kava sur l’un des appareils, le streaming reste limité aux fichiers.

Une fiche partagée disparaît si vous interrompez la liaison ou retirez l’accès. Pour retrouver une page sur Android quand le PC est éteint, [envoyez le lien](#envoyer-une-sélection) et acceptez-le sur le téléphone. Lire cette page demandera toujours Internet.

### Pochettes et miniatures

Les images se chargent à l’affichage. Le téléphone peut fournir la pochette visible dans Kava même si elle n’est pas intégrée au MP3. Pour un fichier du téléphone, la demande du PC ne déclenche aucune recherche sur Internet. Pour un lien enregistré sur Windows, le PC peut récupérer la miniature publique à la première demande. Si la pochette apparaît ou change pendant le partage, Kava actualise l’image sans relancer le morceau. Sans image exploitable, le visuel par défaut reste visible.

Les appareils mémorisés conservent un cache privé d’images. Après une déconnexion, Kava attend la confirmation des droits et de la version de l’image avant de la réutiliser. Il ne garde pas de copie du morceau ou de la vidéo pour cela. Une association temporaire ne crée pas de cache persistant de miniatures distantes. Oublier un appareil efface localement ses miniatures distantes.

Le cache Windows conserve au plus 2 048 images et 64 Mio de données d’image. Le cache Android en conserve au plus 512 et 32 Mio. Les images les moins récemment utilisées sont retirées en premier. Sur Android, **Réglages → Stockage → Utilisation du stockage → Vider le cache** efface aussi ces images. Le prochain affichage peut donc demander de nouveau la miniature.

### Modifier ou arrêter le streaming

Vous pouvez décocher un titre inclus par une playlist sans retirer le reste de cette playlist. Le libellé **Exclu du streaming** permet de le retrouver et de le réactiver. Les titres accessibles par plusieurs playlists ne sont comptés qu’une fois. Pour les fichiers audio et vidéo, la taille maximale est de 128 Gio par fichier. Le catalogue d’un appareil accepte jusqu’à 12 000 titres distincts, envois en attente compris.

- **Windows** garde la sélection de chaque téléphone. Utilisez **Mettre à jour le streaming** après modification, ou **Arrêter le streaming** pour retirer cet accès. Une playlist sélectionnée suit les ajouts et retraits de titres.
- **Android** garde le choix dans le profil du PC. Le partage actif continue en arrière-plan, même si la bibliothèque automatique est encore vide. Utilisez **Appliquer** pour valider vos changements, **Actualiser** en mode manuel pour relire le contenu des playlists ou **Arrêter** dans l’écran ou la notification. Après un arrêt ou une interruption de la liaison, touchez **Partager** pour relancer le partage du téléphone.
- Retirer un titre interrompt son accès à distance. Les autorisations données séparément dans **Accès** et les envois déjà proposés restent indépendants. Le streaming seul n’accorde ni copie dans Kava, ni synchronisation, ni diffusion directe du PC vers une TV. Pour garder un fichier hors connexion, utilisez **Envoyer** ou accordez séparément les droits voulus.

## Envoyer une sélection

**Depuis le PC**, sélectionnez des titres dans la bibliothèque ou ouvrez une playlist et utilisez le bouton du téléphone. Vous pouvez également ouvrir **Mes appareils → Envoyer**, puis cocher des playlists et des titres. Activez **Joindre les pages publiques** si vous souhaitez aussi proposer les liens d’origine disponibles. Vérifiez le téléphone et cliquez sur **Envoyer au téléphone**. Le lot reste en attente dans **Échanges**.

Sur Android, ouvrez **Réception → Voir les titres**. Vérifiez la sélection, y compris les titres cochés avant un changement de filtre. Choisissez le contenu à recevoir.

| Choix | Résultat |
| --- | --- |
| **Fichiers** | Les copies disponibles restent lisibles après l’arrêt du PC. |
| **Liens** | Les pages publiques disponibles sont ajoutées à la bibliothèque. L’ouverture sur le site reste soumise à ses droits d’accès. |
| **Les deux** | Kava utilise les fichiers et les pages disponibles pour les titres choisis. Un titre peut avoir un fichier seul ou un lien seul. |

Utilisez **Comparer**. Le bilan distingue les nouvelles copies, les répétitions, les indisponibilités et les titres sans le format demandé. Vérifiez le volume restant, l’espace libre et le maximum temporaire, puis appuyez sur **Recevoir**. Une sélection partielle ne vaut pas réception de tous les titres initialement proposés.

**Depuis Android**, ouvrez **Envoi**, choisissez la bibliothèque ou une playlist, puis cochez les titres à transmettre. Sélectionnez le contenu et appuyez sur **Proposer**. Sur Windows, ouvrez **Mes appareils → Échanges**, puis **Vérifier les titres → Comparer les copies**. Acceptez la réception seulement si vous reconnaissez le téléphone et sa sélection. Le PC enregistre les nouveaux médias dans les dossiers de destination audio ou vidéo de Kava.

### Interrompre, reprendre ou annuler

- Utilisez la pause sur le téléphone pour suspendre un envoi ou une réception. Après une interruption, rétablissez la liaison et choisissez **Reprendre**. Si la source a changé, comparez la sélection à nouveau.
- Kava compare les fichiers par contenu. Un changement de nom seul ne crée pas une deuxième copie. Le transfert se fait par plages d’octets. La taille, l’empreinte SHA-256 et le contenu multimédia sont contrôlés avant publication. Un pourcentage de 100 % peut précéder la fin des contrôles.
- Sur le PC, **Retirer cet envoi** met fin à une proposition non terminée. Sur Android, vous pouvez la refuser, ou suspendre puis annuler le transfert en cours. Les copies terminées restent sur l’appareil destinataire.
- Si une même page correspond à deux éditions différentes, vérifiez sa fiche sur le PC. Vous pouvez aussi annuler l’envoi puis proposer **Fichiers** pour garder une copie distincte. Une copie déjà vérifiée sera reconnue à la comparaison suivante.
- Consultez **Journal** sur chaque appareil pour distinguer le dernier échange, un transfert interrompu et sa confirmation. Si la dernière confirmation n’est pas encore parvenue au PC, reconnectez le téléphone.

Envoyez uniquement les contenus que vous êtes autorisé à partager. Les fichiers sont copiés tels quels, avec leurs métadonnées intégrées. Les échanges Kava n’ont pas besoin de cookies, d’adresses temporaires de lecture ni de chemins de fichiers du PC. Une sélection peut compter jusqu’à 12 000 titres.

## Limiter le catalogue et les droits du téléphone

Sur le PC, ouvrez **Mes appareils → Accès**. Choisissez les titres et playlists accessibles à ce téléphone et **Enregistrer les accès**. Le téléphone peut consulter et copier ces titres. Une playlist cochée donne aussi accès aux titres ajoutés ultérieurement. Les autres titres de la bibliothèque restent privés. Un envoi ponctuel dans **Envoyer** a son propre cycle de réception et de retrait.

Les options de lecture, de pages publiques, de reprise, de favoris, d’informations modifiées et d’écriture sur le PC se règlent indépendamment. Vérifiez-les pour chaque téléphone. Sur Android, ouvrez **Mon PC** pour rechercher un titre, filtrer par playlist ou distinguer les copies locales des titres du PC. Les miniatures se chargent à la demande. Parcourir le catalogue ne télécharge pas les vidéos. Une fois hors connexion, le dernier catalogue connu reste consultable avec sa date. Les titres déjà sur le téléphone restent lisibles.

### Lire avec les droits d’accès et passer la main

1. Autorisez **Lecture depuis le PC** pour la sélection partagée. Laissez Kava sur le PC et son partage actifs.
2. Sur Android, dans **Mon PC**, ouvrez le menu du titre et choisissez **Lire depuis mon PC**. Vous pouvez avancer dans un fichier compatible. **Copier sur ce téléphone** reste disponible pour l’emporter.
3. Si le PC devient indisponible ou si l’accès est retiré, la lecture à distance s’arrête. Une fois la liaison et les droits rétablis, utilisez la reprise proposée. La liaison ne se rabat pas sur le réseau mobile. Une copie locale peut être lue indépendamment.

Pour changer d’appareil, utilisez le bouton de transmission dans la **File de lecture**. Kava propose le titre en cours à sa position et les titres suivants. Depuis Windows, la proposition permet au téléphone de lire les fichiers de cette file depuis le PC ou d’utiliser les copies locales correspondantes. Dans **Réception**, lancez la suite puis prévenez le PC quand la lecture de cette file est terminée. Dans l’autre sens, acceptez d’abord la réception sur le PC, puis démarrez la lecture à la position proposée dans **Échanges**. Vérifiez le démarrage sur le nouvel appareil avant d’arrêter l’autre lecteur.

### Envoyer une vidéo du PC directement à la TV

Réservez cette option à un **réseau privé de confiance**. Le téléphone commande le PC en HTTPS. Le téléviseur reçoit la vidéo en HTTP local sans chiffrement. Le PC, le téléphone et la TV doivent être sur le même sous-réseau IPv4 privé.

1. Dans **Mes appareils → Accès** sur Windows, partagez la vidéo ou sa playlist avec le téléphone. Activez **Lecture depuis le PC** et enregistrez les accès.
2. Dans **Appareils**, sur la carte de ce téléphone, choisissez **Autoriser la TV**. Vérifiez le nom du téléphone et confirmez. Cette autorisation est désactivée par défaut. Le PC attend la demande du téléphone avant d’ouvrir un accès à une vidéo.
3. Sur Android, choisissez **Lire depuis mon PC**. Dans le menu de diffusion du lecteur, cochez **Du PC directement à la TV**, puis sélectionnez le téléviseur. Le téléphone reste la télécommande. Si la TV ne peut pas ouvrir ce flux, **Passer par ce téléphone** permet d’accepter le relais séparément.
4. Pour retirer l’autorisation sur Windows, choisissez **Couper l’accès TV** sur la carte du téléphone. L’adresse du récepteur apparaît pendant la diffusion. Modifier les accès du téléphone, déplacer ou arrêter le partage réinitialise aussi cette autorisation.

Dans ce mode piloté par le téléphone, la TV ne peut demander que le fichier vidéo sélectionné, déjà disponible sur le PC. Les formats proposés sont MP4, M4V et WebM. La compatibilité dépend des pistes et du téléviseur. Une page en ligne, la lecture ponctuelle d’une file et une offre de copie ne donnent aucun droit de diffusion directe. Les sous-titres externes choisis sur Android restent servis par le téléphone. Voir le [guide Google Cast](cast.md).

Chaque vidéo utilise une adresse temporaire limitée au récepteur choisi. Le PC ferme cet accès à l’arrêt, au changement de titre ou après une révocation. Le téléphone renouvelle l’accès toutes les cinq secondes pendant la séance. En cas de déconnexion brutale, il expire au bout de seize secondes sans renouvellement. Des données déjà reçues peuvent rester brièvement en mémoire sur la TV.

### Suivre une playlist ou partager les reprises

Dans **Suivi** sur Android, sélectionnez les playlists et les informations à échanger. La bibliothèque du PC reste en lecture seule par défaut. Les options grisées nécessitent l’autorisation correspondante dans **Accès** sur le PC.

- **Synchroniser** compare les titres reconnus sur les deux appareils. Une playlist peut rester en attente lorsqu’un titre n’a pas d’équivalent vérifié. Utilisez **Vérifier les copies**, recevez les titres manquants ou autorisez les liens des playlists suivies.
- **Maintenir hors connexion** permet au téléphone de copier les nouveaux fichiers des playlists choisies pendant le suivi. Fixez la limite de volume avant de l’activer. Si la limite est atteinte ou que l’espace manque, les prochaines copies attendent. Les liens autorisés peuvent quand même rejoindre la bibliothèque. Retirer un titre du suivi ne supprime aucun fichier.
- Si deux fiches partagées du PC correspondent à un même fichier sur le téléphone, la copie reste lisible. Kava sépare leurs points de reprise à distance et suspend la synchronisation des champs concernés. Dans **Mes appareils → Accès** sur le PC, gardez une seule fiche partagée pour cette copie, puis relancez **Synchroniser** et comparez les valeurs.
- Les reprises concernent les vidéos et les pistes audio d’au moins dix minutes. Après une lecture depuis le PC, le téléphone conserve la position sur la copie hors connexion une fois le fichier vérifié. Entre la lecture à distance et cette copie, la dernière position enregistrée sur le téléphone compte, y compris un retour au début. Comparez les positions et les dates avant de choisir entre le PC et le téléphone. La synchronisation ne déplace pas la lecture active.
- Le suivi des informations compare les corrections personnelles de titre et d’artiste ainsi que les étiquettes. Effacer une correction rétablit la valeur d’origine sur chaque appareil. Une valeur privée, comme un chemin de fichier placé dans une étiquette, exclut le champ concerné du suivi. Les corrections d’album, les notes et les pochettes personnelles restent locales. Le suivi ne réécrit pas les métadonnées intégrées aux fichiers.
- Pour permettre les modifications du PC, autorisez **Modifications dans les deux sens** sur Windows, puis **Modifier dans les deux sens** sur Android. Les modifications indépendantes, par exemple des favoris différents choisis hors ligne, se combinent. En cas de désaccord, ouvrez **Suivi → À choisir**, comparez les versions et choisissez celle à retenir. Lors d’un conflit d’ordre, l’autre ordre est conservé dans une playlist distincte sur l’appareil concerné. Si vous gardez l’ordre du téléphone, retrouvez l’ancienne version sur Windows sous le nom de la playlist suivi de **Ordre PC conservé**.

### Lire sur le téléphone une transcription faite sur le PC

La liaison ne synchronise ni les notes personnelles ni les transcriptions et sous-titres externes. Une piste intégrée au fichier fait partie de la copie.

1. Sur le PC, sélectionnez la transcription voulue dans **Pistes associées**. Vérifiez son texte et choisissez **VTT** pour conserver le minutage.
2. Copiez ce fichier sur le téléphone, par exemple par câble USB. Ouvrez la même édition du média dans Kava Android.
3. Dans les outils du lecteur, ouvrez **Pistes et sous-titres → Fichier externe → Choisir un SRT ou VTT**. Choisissez le fichier exporté. **Lire et parcourir le texte** permet de retrouver un passage.

## Depuis le panneau Chrome du PC

Choisissez **Ajouter à ma liste mobile** dans le [panneau Chrome](chrome.md). Attendez la prise en charge par Kava Windows avant de fermer Chrome. Si nécessaire, choisissez le téléphone dans **Mes appareils → Échanges** sur le PC. Un appareil hors ligne laisse le lot **En attente**. Une fois reconnecté, le téléphone voit la proposition dans **Réception** et choisit les liens, les copies terminées disponibles ou les deux. La réception est confirmée par le téléphone. Vous pouvez révoquer une proposition encore active dans le panneau ou la retirer dans Kava Windows.

Sur Android, ouvrez les options d’un titre ou cochez plusieurs lignes. Les numéros distinguent les titres identiques. **Recevoir 1 sur 2** confirme ce seul titre et clôt la proposition. Pour le second, préparez un nouvel envoi. Chrome et la vue **Échanges** affichent la quantité confirmée sur le total proposé. Après fermeture complète de Chrome, retrouvez le suivi dans **Échanges**. Après un redémarrage de Windows, ouvrez Kava pour [rétablir le partage](#retrouver-le-pc-à-louverture-de-kava).

Kava retire une sélection en attente si l’une de ses pages est remplacée, masquée ou supprimée avant la réception. Vérifiez la source et préparez une nouvelle sélection depuis le panneau Chrome.

## Reconnexion et fin du partage

| Situation | Action |
| --- | --- |
| Le PC a redémarré | Ouvrez Kava sur les deux appareils. Si le partage reste inactif, vérifiez **Activer le partage à l’ouverture de Kava** sur Windows et **Reconnexion automatique** sur Android. Pour démarrer immédiatement, utilisez **Activer le partage local** sur le PC puis **Reconnecter le PC** sur Android. |
| L’adresse du PC a changé | Sur Windows, actualisez les adresses, sélectionnez celle du réseau commun et confirmez **Déplacer le partage**. Sur Android, reconnectez-vous. La découverte locale peut retrouver le PC. À défaut, ouvrez **Liaison → L’adresse du PC a changé** et recopiez l’adresse et le port actuels. La même identité du PC reste exigée. |
| Le QR a été créé sur une interface virtuelle (WSL, Hyper-V ou VPN) | Dans **Mes appareils**, choisissez **Changer d’adresse réseau** si nécessaire, puis **Actualiser les adresses**. Sélectionnez le Wi-Fi ou l’Ethernet commun et confirmez **Déplacer le partage**. Utilisez **Afficher le QR** et scannez la nouvelle invitation dans Kava. Le déplacement invalide l’ancien QR. |
| Le téléphone ne trouve pas le PC | Vérifiez le Wi-Fi privé, l’adresse IPv4 choisie et le port affiché. Les réseaux invités, un VPN ou l’isolation des appareils peuvent bloquer la liaison. Vérifiez les autorisations de Kava sur le réseau privé dans le pare-feu Windows. Évitez d’ouvrir un port vers Internet. Vérifiez aussi les préférences de réseau non facturé sur Android. |
| L’identité ne correspond plus | Refusez l’accès. Vérifiez le PC et son profil avant d’oublier la liaison et de créer un nouveau QR. |
| Vous voulez interrompre tous les accès | Utilisez **Arrêter** dans **Mes appareils** ou le menu Kava près de l’horloge Windows. Fermer la boîte de dialogue seule laisse le partage actif. |
| Vous retirez un téléphone | Dans **Appareils**, choisissez **Révoquer**. Sur Android, **Oublier ce PC** retire aussi le catalogue mémorisé et les échanges incomplets de cet appareil. Les copies déjà reçues restent disponibles. |

La découverte utilise le réseau local et le service mDNS `_kava._tcp.local.`. Elle aide à retrouver l’adresse. La vérification du certificat a toujours lieu avant l’envoi de l’identifiant de liaison. La commande **Réinitialiser les liaisons** coupe le partage et retire les autorisations de tous les téléphones. Chaque téléphone devra de nouveau être associé.

## Vérifier la liaison en développement

Le [test d’interopérabilité](../scripts/nearby-interop.ps1) utilise un serveur Rust de test isolé, FFmpeg et FFprobe locaux, un APK de débogage et un émulateur Android x86-64 dédié. Lisez l’en-tête du script pour préparer cet environnement. Il vérifie l’identité de l’émulateur. Réservez-lui un profil jetable sans données personnelles. Depuis la racine du dépôt, avec ce profil seul sur le port choisi, un exemple de lancement est

```powershell
pwsh -File .\scripts\nearby-interop.ps1 -Serial emulator-5652 -AvdName KavaNearbyQA51 -CaptureInterface
```

Le test génère des médias synthétiques. Il vérifie notamment la lecture de la matrice du QR par ZXing, les accords, les échanges dans les deux sens, la reprise après interruption, la comparaison des copies, le changement de point de connexion, les conflits hors ligne, un catalogue de 5 000 fiches et la révocation.

- Avec `-CaptureInterface`, le test contrôle aussi les écrans sur des données de test.
- Avec `-Chrome`, la première offre part du panneau Chromium. Playwright le relie au moteur Windows réel par les entrées et sorties standard de Native Messaging. Ce parcours utilise un profil isolé et ne modifie pas le registre Windows. Préparez l’exécutable Windows de débogage et Playwright au préalable.
- Avec `-Cast` seul, l’émulateur commande le PC par HTTPS, construit la demande de lecture Google Cast et joue le rôle du récepteur HTTP. Il vérifie une plage d’octets, le renouvellement au-delà de la première échéance, le fichier entier, la fermeture du port et la révocation sur Windows.

Pour rejouer le test sur le même émulateur de laboratoire, ajoutez `-ResetOwnTestProfile`. Cette option efface les données de débogage marquées par le test. Un essai sur caméra physique, sur le Wi-Fi domestique, sur téléviseur ou avec un téléphone réel demande une vérification séparée.

### Essai du streaming et des miniatures

Préparez les APK de débogage et d’instrumentation, puis la version de débogage Windows avec `npm.cmd run build` et `cargo build --locked --manifest-path src-tauri/Cargo.toml`. Sur un émulateur jetable nommé `KavaNearbyQA52`, le premier test lit les titres du PC dans Media3. Le second lit ceux du téléphone dans WebView2. Par défaut, les médias sont synthétiques et les pages sont vérifiées sans les ouvrir sur Internet. Le deuxième test réinitialise le profil de débogage marqué par le premier.

```powershell
$env:ANDROID_SERIAL = 'emulator-5654'
pwsh -File .\scripts\nearby-interop.ps1 -Serial $env:ANDROID_SERIAL -AvdName KavaNearbyQA52 -CaptureInterface
node scripts/phone-streaming-native.mjs --reset-lab
```

Contrôlez les miniatures, la recherche dans le temps, la réduction du lecteur, la modification de la sélection, l’arrêt et l’absence de copie. Le test Android vérifie la réutilisation des fichiers de cache au retour du PC, le refus hors ligne et le nettoyage. Le test WebView2 remplace la pochette d’un MP3 pendant la lecture, ajoute un album et vérifie les onze images avant et après un arrêt du partage. Il ajoute et retire aussi un lien pendant la connexion dans chaque sens. Avec `--https`, le test lit une vidéo de démonstration de MDN dans les deux lecteurs. Le script de test du lecteur Windows refuse les appareils physiques. Sans installation préalable sur ce profil, on peut l’exécuter seul sans `--reset-lab`.

### Essai du scanner sans appareil physique

Depuis la racine du dépôt, avec PowerShell 7.4 ou ultérieur sous Windows, préparez l’APK universel signé dans `output/android/`. Le SDK doit inclure `cmdline-tools/latest`, l’émulateur et l’image Android 16 `system-images;android-36;google_apis_playstore;x86_64`.

```powershell
pwsh -NoProfile -File .\scripts\nearby-camera.ps1 -Sdk $env:ANDROID_HOME
```

Le script lance un moteur Windows sur la boucle locale, montre son invitation à la caméra virtuelle et utilise le scanner de l’APK. Il compare les huit caractères affichés, confirme l’association, vérifie que le catalogue est vide et révoque l’association. Il ferme ensuite le profil virtuel de test et efface l’image temporaire. Si le port 5668 est occupé, précisez un autre port pair libre avec `-Port`.

Pour contrôler aussi la fenêtre Windows, exécutez `npm.cmd run build` puis `cargo build --locked --manifest-path src-tauri/Cargo.toml`. Avec Playwright et les outils Windows de Kava installés, relancez la commande du scanner avec `-Desktop`. Le profil temporaire de WebView2 affiche le QR. Le test confirme les codes dans les deux applications, choisit une vidéo de synthèse sur deux, la reçoit dans `Movies/Kava` et compare son empreinte avant de vérifier le reçu et d’arrêter le partage. Le mode de débogage utilisé par cet essai reste limité à la boucle locale.

L’option `-Streaming` reprend le parcours `-Desktop` avec l’APK signé et ajoute la lecture dans les deux sens. Le téléphone lit la deuxième vidéo à distance sans la copier. Il autorise ensuite la lecture de la première depuis le PC. Le test vérifie que le PC reconnaît sa propre copie après l’envoi. Il déplace ensuite l’original de test hors de son dossier pour vérifier la miniature, la lecture depuis le téléphone et le retrait de l’accès. Seul le profil de test est modifié.

Pour tester la mise à niveau d’une liaison existante, placez aussi l’ancien APK universel signé dans `output/android/`. L’option `-UpgradeWebStreaming -MobileVersion 0.5.3` ajoute un lien après l’autorisation de streaming, met à jour l’APK de l’émulateur et reconnecte le PC sans nouveau QR. Le parcours ferme et rouvre aussi Kava Windows avant de lancer le nouvel APK. Il lit la vidéo de démonstration de MDN sur Internet et vérifie le retrait de la fiche.
