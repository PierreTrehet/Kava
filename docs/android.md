# Kava pour Android

Kava fonctionne sur les téléphones équipés d’Android 10 ou d’une version plus récente. L’application est en français. Le téléphone garde sa propre bibliothèque. Tu peux l’utiliser sans compte Kava et sans PC. Si tu veux échanger des titres, des playlists ou une position de lecture avec Kava pour Windows, consulte [Mes appareils](appareils.md).

Ce guide décrit les écrans de la version locale **0.5.4**. Les liens d’installation ci-dessous renvoient encore à la version publiée **0.4.11**. Les fonctions de la série 0.5 demandent le nouvel APK.

## Installer sur le téléphone

Télécharge **un seul APK** depuis la [version 0.4.11 sur GitHub](https://github.com/PierreTrehet/Kava/releases/tag/v0.4.11).

| Fichier | Quand le choisir |
| --- | --- |
| [Kava-0.4.11-arm64-v8a.apk](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-0.4.11-arm64-v8a.apk) · 57,1 Mio | Premier choix pour un smartphone ARM 64 bits. |
| [Kava-0.4.11-universal.apk](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/Kava-0.4.11-universal.apk) · 149,3 Mio | Si l’architecture est inconnue ou si Android indique une incompatibilité de processeur. Inclut ARM64, ARM 32 bits et x86-64. |

Dans Kava 0.5.4, ouvre **Réglages → Versions et compatibilité** pour retrouver le choix adapté au processeur. Sur un appareil x86-64 qui accepte aussi les applications ARM64 par traduction, l’interface peut s’ouvrir sans que les outils de téléchargement démarrent. Installe alors l’APK universel de la même version ou d’une version plus récente par-dessus Kava. Garde l’application et ses données en place.

1. Si tu as téléchargé le fichier sur un PC, copie-le dans **Téléchargements** sur ton téléphone, par exemple par USB. Les [empreintes SHA-256](https://github.com/PierreTrehet/Kava/releases/download/v0.4.11/SHA256SUMS.txt) permettent de vérifier les fichiers.
2. Dans **Fichiers**, ouvre l’APK et touche **Mettre à jour** si Kava est déjà installé ou **Installer** pour une première installation. Si Android te demande une autorisation, accorde-la uniquement à l’application qui ouvre cet APK. Tu peux la retirer ensuite. Garde Play Protect actif. [Aide Android](https://support.google.com/android/answer/9457058?hl=fr)
3. Ouvre **Kava**. Dans **Réglages**, touche **Vérifier le moteur** pour contrôler son démarrage. La première préparation peut prendre quelques secondes.
4. Au premier téléchargement, active les notifications si tu veux suivre les transferts hors de Kava.

Garde Kava installé pour conserver ta bibliothèque et tes playlists. Les deux variantes ont le même identifiant `com.kava.mobile` et utilisent le même certificat de signature que les versions 0.4.5 et 0.4.10. [Signature des applications Android](https://developer.android.com/studio/publish/app-signing?hl=fr)

## Sauvegarder et retrouver les playlists et les dossiers

**Pour mettre Kava à jour, laisse la version actuelle installée.** Depuis la version 0.4.4, Kava sauvegarde automatiquement les playlists existantes et les dossiers de la bibliothèque. La sauvegarde se met ensuite à jour quand tu modifies leur contenu.

Dans **Réglages → Stockage → Playlists et dossiers**, tu peux désactiver la sauvegarde automatique, vérifier la dernière copie ou choisir **Sauvegarder maintenant** pour garder une copie supplémentaire. Tu peux aussi passer par l’icône d’historique dans l’onglet **Playlists**.

Les fichiers JSON de `Download/Kava/` sont lisibles dans le stockage partagé du téléphone. Ils contiennent les listes, leur ordre, les épingles et dates de modification connues, les règles de classement, les univers, les dossiers liés, le sous-dossier par défaut et les références aux médias. La version 0.5.0 conserve aussi les favoris, reprises, étiquettes et repères. **Les noms, notes et chemins relatifs sont lisibles dans la sauvegarde.** Les médias, images, accès aux comptes et adresses des liens en sont exclus.

Kava lit toujours les copies créées depuis la version 0.4.4 et restaure les informations disponibles dans chaque copie. Il garde les deux dernières copies automatiques de cette installation. Les copies manuelles et celles des installations précédentes restent disponibles.

1. **Avant une désinstallation**, touche **Sauvegarder maintenant** et vérifie le nom du fichier enregistré. Pour changer de téléphone, copie aussi les médias en conservant leur arborescence.
2. **Après réinstallation**, ouvre **Playlists → Retrouver mes playlists → Choisir une sauvegarde**. Sélectionne dans `Download/Kava/` la copie qui contient tes listes. Vérifie les noms et les nombres de titres avant de toucher **Restaurer**.
3. Choisis **Relier les dossiers** et autorise les emplacements proposés par Android. Tu peux autoriser les dossiers dans n’importe quel ordre et finir plus tard. Un titre manquant garde sa place jusqu’à ce que son fichier soit accessible ou que tu ajoutes de nouveau son lien. Les favoris et repères s’ajoutent. Kava conserve la reprise la plus récente.

Kava ignore une liste identique et ajoute une copie en cas de conflit de nom. Le sous-dossier par défaut actuel reste prioritaire s’il est déjà renseigné. Une ancienne désinstallation sans sauvegarde ne permet pas de connaître les noms et le contenu exact des playlists effacées.

## Retrouver la musique et les vidéos

**Après une mise à jour**, garde Kava installé. À l’ouverture, la bibliothèque affiche les titres déjà enregistrés et recherche les nouveaux fichiers dans les dossiers Kava autorisés, sous-dossiers compris. Les favoris, les playlists et les positions de lecture restent associés aux titres existants.

**Après une désinstallation**, les fichiers du stockage partagé peuvent rester sur le téléphone. [Android demande de rétablir les accès](https://developer.android.com/training/data-storage/shared/media#app-attribution). Les fichiers seuls ne permettent pas de reconstituer les favoris, les playlists ni les positions effacées.

1. Ouvre **Bibliothèque → Retrouver mes médias**. Si tu vois déjà des titres, passe par **+ → Retrouver mes médias** ou **Réglages → Stockage → Retrouver mes médias**.
2. Touche **Musique** et autorise le dossier `Music/Kava` du stockage interne dans le [sélecteur Android](https://developer.android.com/training/data-storage/shared/documents-files#grant-access-directory).
3. Touche **Vidéos** et autorise `Movies/Kava`. Un dossier déjà marqué **Lié** peut être actualisé immédiatement. Si tu as seulement de la musique ou seulement des vidéos, tu peux autoriser l’autre dossier plus tard.
4. Touche **Voir la bibliothèque**. Les fichiers sont lus sur place. Tu peux retrouver les deux types de médias avec **Tout**, **Audio** et **Vidéos**.

Kava utilise la pochette intégrée ou une image de la vidéo. Pour un ancien MP3 importé sans pochette, si la balise de source ou le commentaire contient un lien YouTube individuel reconnu, Kava demande la vignette publique à YouTube à l’affichage du titre. Une connexion autorisée est nécessaire la première fois. L’image reste ensuite dans le cache local jusqu’à son effacement. Le fichier d’origine reste intact. Sans source exploitable ni image disponible, l’icône musicale reste visible.

Pour les nouveaux MP3 et M4A YouTube, Kava essaie d’intégrer la pochette avant l’enregistrement final, sans réencoder le son. Si l’image est inaccessible ou l’espace insuffisant, l’enregistrement du son reste prioritaire.

## Télécharger et lire

- Depuis une autre application, choisis **Partager → Kava**. Tu peux aussi coller un lien dans **Transferts**. L’analyse démarre automatiquement. Le transfert attend ta confirmation.
- Choisis **Vidéo** ou **Audio**. Pour l’audio, choisis MP3 ou M4A. Pour une vidéo, choisis une qualité ou ouvre **Mode expert** pour sélectionner les pistes proposées. Les formats et débits accessibles dépendent de la source.
- Pour une playlist ou un podcast, coche les titres souhaités. Les listes longues se chargent par pages de 100. Pour plusieurs adresses indépendantes, ouvre **Plusieurs liens** ou **Liens** sur petit écran. Colle une adresse par ligne ou choisis **Importer un fichier texte**. Vérifie les doublons et les lignes invalides. Au-delà de 50 liens valides, Kava prépare plusieurs groupes à confirmer séparément.
- Quand tu télécharges une playlist depuis son lien, Kava crée la playlist du même nom avec les titres sélectionnés. Si tu complètes la sélection depuis la même source, Kava retrouve la liste, même renommée. Une liste personnelle homonyme reste séparée. **Dossier et playlist** permet de changer de destination ou de choisir **Aucune playlist**. Les liens individuels et **Plusieurs liens** conservent le classement manuel.
- La file continue en arrière-plan. Après un arrêt forcé, touche **Reprendre**. La reprise au même octet dépend du serveur. Une erreur sur un élément laisse avancer les suivants. L’option **Réseaux non facturés uniquement** suspend les transferts sur une connexion signalée comme limitée. L’analyse des liens reste possible.
- **Bibliothèque → +** permet de sélectionner des fichiers ou un dossier avec le sélecteur Android. Pour rechercher de nouveaux médias dans un dossier déjà lié, retourne dans **+** et utilise l’icône d’actualisation. Dissocier ce dossier retire ses titres de Kava tout en gardant les fichiers.
- Recherche par mots, filtre par type, favori, source, format, playlist ou dossier et bascule entre liste et mosaïque. Dans **Playlists**, tu peux réordonner les titres.
- Le lecteur propose la lecture en arrière-plan, un mini-lecteur dans Kava, la vitesse, la répétition, la lecture aléatoire et une file modifiable. La position est mémorisée pour les vidéos et les pistes audio d’au moins dix minutes. Le mode vidéo plein écran permet de pivoter et masque le décor.

### Garder un lien pour plus tard

1. Après l’analyse, choisis **Ajouter à la bibliothèque** pour conserver une page sans télécharger le média. Choisis aussi une playlist si tu veux classer le titre. Cette action demande une page réutilisable et ne garantit pas que la source restera accessible.
2. Ouvre la fiche dans **Bibliothèque** pour lire en ligne. Pour passer hors connexion, ouvre **⋮ → Conserver hors connexion** ou utilise la commande du lecteur. Le fichier terminé rejoint la même fiche avec ses favoris, ses playlists et sa reprise.
3. Si le fichier existe déjà, **Lire ma copie** et **Classer la copie** le réutilisent. Choisis **Autre version · créer un nouveau fichier** uniquement si tu veux garder plusieurs versions.
4. Si la page a changé, ouvre **⋮ → Réparer le lien**, indique sa nouvelle adresse, puis touche **Analyser le lien**. Compare le titre, l’auteur et la durée avant **Utiliser cette source**. Le nom choisi, la couverture, les favoris, les listes et la position restent associés à la fiche. Si le transfert d’un lien enregistré a échoué, réparer sa source efface les fragments incomplets après confirmation. Relance ensuite **Conserver hors connexion**.

Quand une publication contient plusieurs vidéos, coche un seul titre pour accéder aux commandes de sa copie. Si le site numérote simplement les lecteurs par ordre d’apparition, Kava compare leurs sources pour retrouver le lecteur sélectionné après un changement d’ordre. Les adresses temporaires des flux restent en mémoire pendant l’utilisation.

Si le lecteur a disparu ou que la fiche ne contient que son ancien numéro, utilise **Réparer le lien**. Dans **Quel lecteur conserver ?**, choisis le lecteur actuel, vérifie le titre et confirme avec **Utiliser cette source**. Si plusieurs lecteurs restent impossibles à distinguer, indique un lien individuel. Si l’éditeur remplace un fichier à la même adresse, Kava ne peut pas le détecter à partir de l’adresse seule.

Sur une fiche avec un lien et une copie, **Oublier le lien** conserve le fichier. **Retirer la copie locale** supprime le fichier du téléphone et conserve le lien. Vérifie d’abord que la page reste accessible. **Retirer la fiche** enlève le titre de Kava et de ses playlists, ainsi que ses repères et sa reprise. Le fichier éventuel reste sur le téléphone. Si tu as relié la fiche à un fichier importé, Kava protège cet original et ne propose plus **Retirer la copie locale**.

### Profils, transferts et abonnements

- Dans le choix du format, utilise **Mémoriser ces réglages** pour réutiliser le format, la qualité et la destination. Vérifie si le profil permet de choisir une autre qualité lorsque la cible manque. La source, la qualité visée et les caractéristiques vérifiées du fichier peuvent différer.
- **Transferts → Gérer les transferts** donne accès aux actions de groupe. Le menu d’un titre permet de le placer **En priorité**. Dans **Réglages → Horaires et charge**, définis les heures de transfert et, si besoin, limite-les aux périodes de charge. Android peut différer une reprise en arrière-plan.
- Ouvre **Transferts → Podcasts et chaînes → Suivre une source** pour saisir l’adresse HTTPS d’un flux RSS ou la page d’une chaîne. Tu peux vérifier les nouveautés, les marquer comme vues, les garder sous forme de liens ou lancer leur analyse. Vérifie les choix d’actualisation et de téléchargement propres à chaque source.
- En cas d’échec, ouvre le **Diagnostic local** avant de le copier. Le rapport indique l’étape, les versions et une piste d’action sans reproduire l’adresse, le chemin ou le message brut du moteur. Une cause incertaine reste signalée comme telle.

### Stories et commandes de lecture

- **Instagram**. Colle un lien de story ou choisis **Partager → Kava**. Garde **MP4 avec son** et touche **Télécharger en MP4**. Si tu choisis **Regarder et télécharger**, Kava enregistre le même format à partir des données du lecteur. Dans les deux cas, il vérifie le son avant de rendre la vidéo visible dans la galerie.
- **Collections**. **Toutes les stories vidéo disponibles** affiche les vidéos en cours du même compte. Un lien vers des stories **À la une** ouvre directement cette collection. Décoche les vidéos à exclure puis touche **Télécharger**. Les stories signalées avec une musique ajoutée sur Instagram ou sans piste audio disponible restent désactivées. Voir [les limites et les tests](plateformes.md#stories-instagram-dans-kava-0411).
- Si Instagram demande une connexion, choisis **Se connecter à Instagram** dans le message ou ouvre **Réglages → Comptes connectés → Instagram**. Termine la connexion sur la page Instagram. Si tu tournes le téléphone en paysage pendant la saisie, le clavier se replie. Touche de nouveau le champ pour continuer. Kava réessaie l’analyse du lien en attente. Tu peux retirer cette session sur le même appareil dans les réglages. Aucun cookie de ton navigateur n’est importé.
- **File de lecture**. Maintiens un titre, fais-le glisser et relâche-le à sa nouvelle place. La liste défile près de ses bords. Le déplacement désactive la lecture aléatoire pour respecter l’ordre affiché. La croix retire le titre de la file. Avec TalkBack, les actions « Monter » et « Descendre » restent accessibles sur chaque titre selon sa position. L’ordre de la playlist d’origine reste intact.
- **Vidéo**. Avec la rotation Android activée, tourne le téléphone à l’horizontale dans le lecteur ouvert. Le plein écran automatique se ferme au retour en portrait. Écarte deux doigts sur l’image pour remplir l’écran, quitte à rogner les bords. Rapproche-les pour revoir toute l’image.

## Parcourir la bibliothèque

Si ta liaison est mémorisée, [ouvrir Kava sur le PC](appareils.md#retrouver-le-pc-à-louverture-de-kava) réactive par défaut le partage sur le même réseau. Sur le téléphone, **Réglages → Mon PC → Liaison → Reconnexion automatique** permet de retrouver le PC pendant que Kava est ouvert.

Dans la bibliothèque, **PC uniquement** affiche les titres que le PC t’autorise à lire et dont tu n’as pas de copie vérifiée. Tu peux voir les miniatures et lancer une vidéo ou un morceau en Wi-Fi. Les [liens enregistrés sur le PC](appareils.md#lire-un-lien-enregistré-sur-lautre-appareil) apparaissent aussi. Quand tu touches un lien, le téléphone ouvre le flux sur Internet sans ajouter de téléchargement. **Sur ce téléphone** affiche tes fichiers locaux. **Tout** réunit les deux et tes liens habituels. Les filtres d’appareil disparaissent à la déconnexion.

Pour lire ta bibliothèque sur le PC, ouvre **Réglages → Mon PC → Streaming**. Choisis **Toute la bibliothèque**, puis **Partager** ou **Appliquer**. Les nouveaux fichiers et les liens publics compatibles deviennent accessibles pendant le partage. Tu peux décocher des titres, passer à **Ma sélection** pour choisir des playlists ou [arrêter le partage](appareils.md#modifier-ou-arrêter-le-streaming). Une sélection existante reste inchangée après la mise à jour. Le [cache des miniatures](appareils.md#pochettes-et-miniatures) évite de redemander les images inchangées à chaque reconnexion.

L’icône **Explorer la bibliothèque** ouvre les artistes, albums, créateurs, dossiers et étiquettes. **Chercher partout** retrouve aussi les playlists, les repères et les passages dont la recherche a été activée. **État de l’index** permet de contrôler les accès et de réessayer un dossier. Pour un titre déplacé, ouvre **⋮ → Relier le fichier**, puis compare nom, durée et taille. **Doublons et versions** aide à comparer deux fiches avant toute réaffectation.

Le menu **⋮ → Modifier la fiche** corrige les informations affichées dans Kava sans réécrire le fichier d’origine. Utilise **Origine et détails** pour retrouver la source, le fichier, la qualité et les playlists. Depuis les filtres de la bibliothèque, **Enregistrer cette vue** crée une playlist dynamique qui suit les changements de la bibliothèque.

En liste ou en mosaïque, maintiens le doigt sur un titre jusqu’à la coche verte. Touche les autres titres pour les sélectionner ou les retirer, puis utilise la barre d’actions.

- **Playlist** crée une liste avec la sélection et laisse les fichiers sur place.
- **Dossier** propose un véritable déplacement. Vérifie les chemins affichés sous `Music/Kava` et `Movies/Kava`, puis touche **Déplacer**. Pour les imports du stockage interne, [Android doit autoriser le déplacement](https://developer.android.com/reference/android/provider/DocumentsContract.Document#FLAG_SUPPORTS_MOVE). Si nécessaire, autorise les dossiers d’origine et de destination. Les titres qui restent à déplacer gardent leur coche.
- **Autres actions de sélection** propose notamment de corriger plusieurs fiches ensemble ou de les envoyer au PC.
- La croix quitte le mode sélection. Le bouton Retour l’annule également.

## Retrouver une playlist ou un morceau

- **Toutes** affiche aussi les listes vides et celles qui ont encore des fichiers à retrouver. **Audio** et **Vidéos** isolent les listes d’un seul type. **Mixtes** regroupe celles qui combinent les deux.
- Recherche le nom d’une playlist, un titre, un artiste ou un nom de fichier. La recherche accepte plusieurs mots et ignore les accents et les majuscules. Par exemple, écris « ophelie » puis touche la playlist qui affiche le morceau trouvé. Kava le met en évidence sans lancer la lecture. En revenant à la liste, tu retrouves ta recherche, le tri et ta position.
- Le tri **Récentes** place les dernières modifications en tête. Une ancienne playlist sans date est classée par nom après celles dont la date est connue. Tu peux aussi trier par nom, nombre de titres ou durée totale. **⋮ → Épingler en haut** garde tes playlists préférées en tête du tri.
- Avec **Nom de A à Z**, à partir de dix résultats et de deux initiales parmi les listes non épinglées, utilise les lettres à droite ou le bouton **A–Z**. Après défilement, la loupe du bandeau ramène à la recherche et aux filtres.
- Dans une playlist mixte, choisis **Audio** ou **Vidéos** pour limiter la lecture aux titres visibles et disponibles. Le lecteur indique le nom de la liste et ta position dans la file. Une fois le lecteur réduit, tu peux retrouver le morceau en cours ou en pause grâce à son indicateur. **Revenir au titre en cours** apparaît lorsqu’il fait partie des résultats et sort de l’écran.
- Touche **+** pour ajouter des médias. Les titres déjà dans la playlist sont masqués. Tu peux changer de filtre ou de recherche sans perdre ta sélection. Valide en bas de l’écran, ou ferme le panneau pour annuler tous les ajouts.

### Composer ou emporter une playlist

Dans **Playlists → Outils des playlists**, indique les listes à utiliser pour l’opération choisie.

- **Mes univers** regroupe les playlists sous un nom, une couleur et une image facultative. **Composer selon la durée** aide à préparer une écoute à partir d’un nombre de minutes. **Comparer et fusionner** crée une nouvelle liste en gardant les deux originales.
- **Prête hors ligne ?** vérifie les fichiers, les liens à télécharger, les autorisations et l’espace libre. Fixe un budget en minutes ou en Go si tu le souhaites. Un titre présent dans deux listes compte une seule fois. Les titres sans durée ou poids connu peuvent rester hors budget. Kava ne supprime aucun autre fichier pour libérer de la place.
- **Importer ou exporter une M3U8** transporte les références aux fichiers locaux. Vérifie les titres reconnus et ceux à retrouver avant l’import. Kava garde les références à rétablir si le dossier est absent, même si un fichier porte le même nom ailleurs. L’export écarte les chemins contenant des informations d’accès.
- **Emporter les fichiers** prépare une seule copie de chaque fichier choisi. Utilise **Vérifier les fichiers**, puis sélectionne un ZIP unique ou **Découper en volumes de 1 Gio**. Coche **Je peux copier ces fichiers**. Pour les volumes, appuie sur **Choisir où créer les volumes** et indique le dossier parent.
- Sur l’autre appareil, ouvre **Importer une archive**. Utilise **Choisir un ZIP de Kava** pour une archive unique. Pour un export fractionné, choisis **Choisir un dossier de volumes** et ouvre le dossier contenant `kava.parts.json`, `kava.zip.0001` et les parties suivantes. Garde-les ensemble, sans les renommer. Vérifie les éléments reconnus, manquants ou incompatibles avant de poursuivre.

Si un autre fichier remplace un original à la même adresse, **Retrouver mes médias** peut demander de comparer les deux éditions. La vérification s’appuie sur la taille et, si elle est déjà connue, l’empreinte du contenu. La comparaison des doublons et la préparation d’une archive permettent d’établir cette empreinte. L’ouverture courante ne relit pas tous les fichiers. N’accepte la nouvelle édition que si tu souhaites lui rattacher les corrections et le classement de la précédente.

### Changer l’ordre des titres

Efface la recherche dans la playlist et reviens sur **Tout** pour déplacer des titres. Dans une playlist, les numéros de piste viennent d’abord des métadonnées, puis du début du titre ou du nom de fichier. Les pistes numérotées suivent l’ordre numérique et les autres gardent leur place. Pour déplacer un titre, maintiens le doigt dessus puis fais-le glisser. L’ordre manuel reste prioritaire, y compris après restauration. Utilise **⋮ → Trier par numéro de piste** pour revenir au tri automatique. Les flèches de **Modifier** restent disponibles.

Dans **Bibliothèque**, choisis **Titres A–Z** ou **Artistes A–Z**. Touche une lettre à droite ou fais glisser le doigt le long de l’index. La lettre s’affiche en grand et la liste suit le geste. Le bouton **A–Z** ouvre les lettres dans une grille de grandes touches, pratique sur les petits écrans ou en paysage. Touche de nouveau l’onglet actif pour remonter au début.

L’index suit la recherche et les filtres en liste comme en mosaïque. Seules les lettres présentes dans les résultats sont proposées. « Élodie » figure sous **E**, « Œil » sous **O** et les chiffres sous **#**. Quand il reste une seule section, l’index s’efface. **Récents** retrouve l’ordre d’ajout.

Kava corrige à l’affichage certains titres et noms d’artistes mal décodés par Android. La correction s’applique aussi aux imports existants. Elle ne renomme aucun fichier et ne modifie pas les métadonnées d’origine.

Dans le menu **⋮** d’un titre, choisis **Lire ensuite** ou **Ajouter à la file de lecture** pour mélanger audio et vidéo. Réduis le lecteur pour changer d’onglet en gardant l’image en mouvement et les commandes de lecture. Touche le lecteur réduit pour revenir au média en cours à la même position.

## Commencer la lecture sans attendre la fin

Partage un lien individuel, par exemple depuis YouTube, puis choisis **Vidéo** ou **Audio** et la qualité souhaitée. Quand une piste compatible est disponible, Kava propose trois actions.

| Action | Résultat |
| --- | --- |
| **Regarder** ou **Écouter** | Kava garde temporairement les données lues. Touche **Conserver hors connexion** dans le lecteur pour enregistrer le titre à tout moment. |
| **Regarder et télécharger** ou **Écouter et télécharger** | La lecture démarre après la mise en mémoire tampon. Kava termine la sauvegarde en arrière-plan, même si tu fermes le lecteur. |
| **Télécharger** | Le transfert classique continue de fonctionner pour les titres individuels, les lots et les playlists. |

Le curseur jaune indique la position de lecture. Le vert clair montre ce que le lecteur a déjà mis en mémoire tampon. Le pourcentage sous les commandes concerne le transfert complet. Après avoir réduit ou fermé le lecteur, touche le titre en cours dans **Transferts** pour le retrouver. Mettre la lecture en pause laisse le téléchargement avancer. Pour arrêter toute consommation de données, ferme le lecteur et mets le transfert en pause.

**Écran éteint ou verrouillé**, tu peux continuer à écouter la piste audio ou le son de la vidéo, avec ou sans sauvegarde. Les commandes multimédias d’Android permettent de mettre en pause et de reprendre sans rouvrir Kava. Au déverrouillage, l’image reprend à la position atteinte. Une connexion autorisée reste nécessaire tant que le flux n’est pas disponible hors connexion. **Fermer le lecteur** arrête volontairement la lecture.

En mode audio, Kava demande de préférence une piste sans vidéo. Si la source fournit uniquement du son intégré à la vidéo, un message le précise. Le format MP3 ou M4A s’applique au fichier final. Quand le son et l’image sont séparés, Kava lit les deux pistes ensemble puis les assemble avec FFmpeg. Il peut y avoir un délai de finalisation à 100 %.

Pour une piste directe compatible, le lecteur et le transfert partagent un cache privé. En lecture seule, ce cache est temporaire et limité à environ 96 Mio par piste. Les octets encore présents sont réutilisés au moment de l’enregistrement. Une interruption brutale ou un saut vers une partie évincée du cache peut nécessiter une nouvelle requête. Les transferts non terminés gardent leur cache pour la reprise. Prévois de la place pour ce cache, l’assemblage et la copie finale.

La réutilisation des octets nécessite une piste directe compatible et un serveur acceptant les plages d’octets. Pour un flux à la demande HLS ou DASH compatible, le lecteur lit les segments et la conservation hors connexion lance un transfert distinct. Les directs en cours et les pistes protégées ne se lisent pas de cette façon. Pour un lot ou une playlist, choisis les titres à télécharger ou à ajouter à la bibliothèque.

### Si YouTube demande une vérification

Une vidéo publique peut aussi déclencher cette demande. Sur un lien vidéo individuel reconnu, Kava affiche la miniature et, si disponibles, le titre et la chaîne. Si tu as déjà enregistré le titre dans Kava, tu peux ouvrir la copie locale.

- **Lire avec YouTube** ouvre le [lecteur officiel](https://developers.google.com/youtube/player_parameters?hl=fr) dans Kava. Touche le bouton de lecture de YouTube. Ce mode nécessite que la vidéo accepte la lecture intégrée. Laisse l’écran du lecteur ouvert. L’audio seul, le lecteur réduit de Kava, l’écoute écran verrouillé et l’enregistrement hors connexion restent propres à la lecture directe.
- **Réessayer** relance l’analyse directe. Kava ne répète pas automatiquement une demande de vérification et ne transmet aucun cookie du lecteur YouTube à yt-dlp.
- **Ouvrir dans YouTube** ouvre la page d’origine dans l’application associée au lien.

Pour éviter les requêtes en double, Kava peut réutiliser pendant trois minutes la dernière analyse réussie d’une vidéo YouTube individuelle. Les adresses temporaires des pistes restent en mémoire. Le renouvellement d’un accès expiré demande des adresses neuves.

## Reprendre la lecture et travailler sur un passage

Dans **Réglages → À l’ouverture**, choisis **Transferts**, **Bibliothèque** ou **Reprendre**. **Reprendre la session en pause** restaure la file, le titre, sa position, la répétition et le mode aléatoire. Les éléments indisponibles sont signalés. Dans le menu d’un titre, tu peux marquer la lecture comme terminée, masquer le titre de Reprendre ou repartir du début. L’historique de lecture est facultatif.

Depuis le lecteur, ouvre **Outils de lecture**.

- **Repères et chapitres** conserve un instant, son nom et une note. **Lire les chapitres du fichier** récupère les chapitres disponibles. Pour répéter une partie, choisis **Marquer le début A**, avance, puis touche **Poser B**. Tu peux enregistrer le passage ou quitter la boucle. **Exporter mes notes** produit un fichier Markdown ou texte à partager volontairement.
- **Arrêt programmé** propose une durée, la fin du titre ou la fin du chapitre disponible. **Vitesse et sauts** règle la vitesse, les bonds avant et arrière et la reprise avec un léger recul par catégorie.
- **Volume et enchaînement** utilise les niveaux ReplayGain présents ou une mesure locale. Le réglage par album conserve les écarts entre morceaux. Le fondu facultatif baisse puis relève le volume entre titres compatibles. Il ne modifie pas les fichiers.
- **Pistes et sous-titres** propose les langues disponibles et **Choisir un SRT ou VTT**. Pour apporter une transcription du PC, exporte-la en VTT, copie le texte sur ton téléphone et choisis ce fichier depuis le média correspondant. **Lire et parcourir le texte** permet de rejoindre un passage. L’indexation reste facultative, y compris pour un enregistrement audio. **Réglages → Lecture → Rechercher dans les sous-titres** permet de gérer la recherche sans supprimer les médias.
- **Partager un extrait** prépare une copie courte ou allégée. Vérifie sa durée, sa taille, le début et la fin avant de choisir une application destinataire. Sur batterie, la limite est de 45 secondes en vidéo et de 2 minutes en audio. Branché, le téléphone peut préparer jusqu’à 5 minutes. La copie peut être supprimée immédiatement. Kava nettoie celles de plus de 24 heures, au prochain démarrage si nécessaire. L’original reste intact.

### Vidéo, widget et autres écrans

- Touche deux fois le côté gauche ou droit de la vidéo pour reculer ou avancer. Dans **Réglages → Lecture → Gestes vidéo**, tu peux désactiver ces gestes et le pincement. En plein écran, le cadenas bloque les commandes. Le bouton de déverrouillage reste visible.
- Sur un appareil compatible, **Image dans l’image** garde la vidéo au-dessus des autres applications. L’option automatique se règle dans **Réglages → Lecture**. Pour diffuser sur un téléviseur, consulte [Google Cast](cast.md). Après un arrêt volontaire de la diffusion, tu peux changer de titre sur le téléphone sans recevoir d’alerte TV. Une perte de connexion en cours de diffusion est signalée une seule fois.
- Ajoute le widget Kava depuis l’écran d’accueil d’Android. Choisis la playlist épinglée dans **Réglages → Appareils → Widget Kava**. Seul un toucher sur **Coller** demande la lecture du presse-papiers. Tu peux masquer les titres en permanence sur le widget.
- **Mode discret** dans **Réglages** masque les titres des notifications et suspend l’historique de lecture pour la session. Les fichiers et l’état des transferts restent visibles.
- Le catalogue expérimental Android Auto propose **Favoris**, **Playlists** et **Reprendre** pour les cours et podcasts. Il se limite aux pistes locales et à 60 éléments par rubrique. La disponibilité sur une unité de bord dépend de la prise en charge d’Android Auto et du mode d’installation.

## Mise à jour de yt-dlp

Dans **Réglages → Mises à jour de yt-dlp**, la vérification automatique est activée par défaut. Kava interroge la dernière publication stable officielle de yt-dlp sur GitHub à l’ouverture si la vérification est due et programme un contrôle quotidien avec Android. Le système peut le différer selon la connexion et la batterie. **Réseaux non facturés uniquement** s’applique aussi aux mises à jour.

**Vérifier maintenant** lance le contrôle à la demande. Kava vérifie la [signature de la liste des empreintes](https://github.com/yt-dlp/yt-dlp#release-files) avec la clé publique du projet incluse dans l’APK, contrôle l’empreinte SHA-256 de l’archive Python et teste son numéro de version avant activation. Une mise à jour invalide conserve le moteur précédent. Si l’archive installée est endommagée, Kava revient au moteur embarqué. Après une mise à jour, **Rétablir la version intégrée** permet aussi de revenir manuellement en arrière et désactive les mises à jour automatiques.

Seul yt-dlp se met à jour de cette façon. FFmpeg, FFprobe, Python et QuickJS restent fournis dans l’APK signé. **Réglages → Versions et compatibilité** distingue le moteur, l’application et les outils intégrés. L’extension Chrome est réservée à Kava sur Windows.

## Fichiers et limites

Les vidéos terminées vont dans `Movies/Kava/` et les pistes audio dans `Music/Kava/`. Android les rend accessibles aux autres applications via [MediaStore](https://developer.android.com/training/data-storage/shared/media). Prévois également de la place pour le fichier de travail pendant le téléchargement et la copie finale.

Dans **Bibliothèque → ⋮ → Supprimer le fichier**, vérifie le nom affiché puis touche **Supprimer**. Kava efface le fichier dans son dossier sur le téléphone, puis retire le média de la bibliothèque, des playlists et de la file de lecture. **Cette action peut être définitive**, y compris pour un fichier importé ou un titre d’un dossier lié. **Annuler** conserve le fichier et son entrée.

Pour un ancien import en lecture seule, Kava peut te demander de sélectionner à nouveau le même fichier avant confirmation. Si tu sélectionnes un autre fichier, si le fournisseur refuse la [suppression du document](https://developer.android.com/training/data-storage/shared/documents-files#delete) ou si Kava détecte une modification, l’entrée reste dans la bibliothèque.

**Retirer de la playlist**, **Retirer de la file** et **Dissocier** un dossier conservent les fichiers sur le téléphone.

**Réglages → Stockage → Utilisation du stockage** sépare les originaux importés, copies Kava, transferts interrompus et données temporaires. Consulte les fichiers les plus lourds et le détail de **Vider le cache** avant de confirmer. Les originaux, favoris et téléchargements à reprendre sont conservés.

L’outil Windows de conversion de fichiers locaux reste propre au PC. Sur Android, FFmpeg sert notamment à assembler les pistes reçues, enregistrer l’audio dans le format choisi et préparer les copies courtes de partage.

Utilise des médias que tu es autorisé à télécharger. La connexion facultative à Instagram reste propre à cet appareil. Les directs en cours, les contenus protégés et certaines pages exigeant une connexion ou une vérification humaine peuvent être indisponibles. La reconnaissance d’un lien ne garantit pas que la plateforme livrera le fichier.

## Reconstruire sous Windows

Le module `android/` utilise Kotlin, Jetpack Compose et Media3 indépendamment de Tauri. Il réutilise le logo, la feuille et l’hibiscus de `src/assets/`. Le dépôt contient le wrapper Gradle 8.13, les schémas Room et les tests. Il faut PowerShell 7, un JDK 17, la plateforme Android 36 et les Build Tools 35.0.0. La première compilation télécharge les dépendances.

```powershell
pwsh -File .\scripts\build-android.ps1
```

Le script accepte aussi `-SdkRoot` et `-JdkRoot`. Il cherche les variables d’environnement habituelles, le SDK local dans `target/kava-android/sdk`, puis le SDK Android standard. Il exécute les tests unitaires et Android Lint, contrôle les bibliothèques natives 64 bits, génère les deux APK, vérifie leurs signatures et écrit `SHA256SUMS.txt` dans `output/android/`. Les APK sont exclus de Git. Le script ne les publie sur aucun service.

Lors de la première compilation sur un poste neuf, le script génère une clé personnelle hors du dépôt dans `%LOCALAPPDATA%\KavaAndroid\signing\`. Un APK signé avec une autre clé ne peut pas mettre à jour la version publiée. Pour tester le code à côté de la version officielle, utilise `./android/gradlew.bat -p android :app:assembleDebug` et le paquet `com.kava.mobile.debug`. Conserve `Kava.p12` et `password.dpapi` en privé, ainsi que l’accès au profil Windows qui protège le mot de passe. Une copie du fichier DPAPI seul ne suffit pas sur un autre profil.

Pour la prochaine version, incrémente `versionCode` dans `android/app/build.gradle`. Pour changer de version du moteur, mets aussi à jour `engineVersion` et l’empreinte vérifiée dans `android/app/resources.gradle`.

### Moteur et tests

- Le moteur embarqué est [yt-dlp 2026.12.12](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12). Les exécutables Android de Python, FFmpeg, FFprobe et QuickJS proviennent de [youtubedl-android](https://github.com/yausername/youtubedl-android) 0.18.1. Les archives sont contrôlées par SHA-256. Pour les ABI 64 bits, les bibliothèques WebP de l’archive FFmpeg sont remplacées par les versions Termux épinglées dans `resources.gradle`. La tâche `verifyReleaseApk` vérifie les segments ELF, y compris dans les archives internes, pour les [pages de 16 Ko](https://developer.android.com/guide/practices/page-sizes).
- La lecture s’appuie sur [Media3](https://developer.android.com/media/media3/session/background-playback) et un service `MediaLibraryService` partagé avec le catalogue automobile. La file de transfert utilise un service de premier plan et une base Room locale.
- Le [protocole Android de test local](../android/qa/README.md) décrit les mires MP4, HLS et DASH, les mesures audio et les essais avec 5 000 ou 25 000 titres.
- Pour les tests instrumentés, utilise uniquement un émulateur de test dédié. Les essais locaux utilisent de courts médias synthétiques et un flux de podcasts sur l’adresse de boucle locale. L’essai de lien public est facultatif et exige l’argument `kavaLink`.
- Le test facultatif `kavaArtwork=yes` utilise `recovery-fixture.mp3` dans le cache de l’application de débogage. Fournis un enregistrement synthétique de 20 secondes avec un champ ID3 `PURL` pointant vers une vidéo YouTube publique dont tu peux utiliser la vignette.

```powershell
.\android\gradlew.bat -p android :app:testDebugUnitTest :app:lintDebug
.\android\gradlew.bat -p android :app:connectedDebugAndroidTest
```

Pour rejouer le parcours de bout en bout, choisis un émulateur dédié avec l’APK installé, les réglages par défaut et une bibliothèque de test. Le script utilise Node, ADB et FFmpeg, arrête et relance Kava, puis supprime le média qu’il a généré. Ne le lance pas sur l’émulateur utilisé en parallèle pour des essais manuels. Renseigne `ANDROID_HOME`, `ANDROID_SERIAL` et, si nécessaire, `FFMPEG`.

```powershell
$env:ANDROID_SERIAL = 'emulator-5586'
$env:KAVA_RELEASE_TEST = '1'
$env:KAVA_EXTENDED_TEST = '1'
node .\scripts\android-smoke.mjs
```

Sans `KAVA_RELEASE_TEST`, le script utilise `com.kava.mobile.debug`. Les essais étendus couvrent une erreur HTTP, la relance, l’annulation en cours de téléchargement et la détection de doublons dans un lot.

Pour tester l’index et la file mixte, utilise un émulateur dédié avec une bibliothèque de débogage vide, l’APK de débogage et son APK de tests. Ces essais créent 5 000 entrées synthétiques à partir de deux fichiers locaux, puis les retirent. Ils contrôlent notamment le glissement sur l’index, les accents, les favoris, les deux vues, la position du lecteur réduit et le passage automatique de la vidéo à l’audio.

```powershell
Remove-Item Env:KAVA_RELEASE_TEST, Env:KAVA_STREAM_TEST, Env:KAVA_SCREEN_OFF_SECONDS -ErrorAction SilentlyContinue
try {
    foreach ($test in 'seed', 'index', 'queue') {
        $env:KAVA_LIBRARY_TEST = $test
        node .\scripts\android-smoke.mjs
        if ($LASTEXITCODE) { throw "Échec du test $test" }
    }
} finally {
    $env:KAVA_LIBRARY_TEST = 'clean'
    node .\scripts\android-smoke.mjs
    Remove-Item Env:KAVA_LIBRARY_TEST
}
```

Pour les essais de streaming, définis `KAVA_STREAM_TEST` avant de relancer le script. Les valeurs `video`, `audio`, `promote`, `temporary` et `resume` couvrent la vidéo, le M4A, la conservation en MP3 pendant l’écoute, la lecture sans sauvegarde et la reprise. Le serveur de test en boucle locale contrôle les plages reçues et refuse les lectures réseau lors de la vérification du fichier final. La valeur `split` exige l’APK de débogage et son APK de tests instrumentés. Elle vérifie la lecture de deux pistes séparées puis leur assemblage. La valeur `updates` exige une connexion à GitHub. Le test instrumenté facultatif `kavaUpdate=yes` utilise un dossier isolé et simule une ancienne version pour vérifier l’installation d’une vraie archive signée et détecter sa corruption.

Pour tester une mise à niveau, installe l’ancienne version sur un émulateur dédié, définis `KAVA_RELEASE_TEST=1` et fais pointer `KAVA_UPGRADE_APK` vers l’APK signé correspondant au processeur dans `output/android/`. Utilise la version universelle sur x86-64, puis lance le script sans `KAVA_STREAM_TEST`.

La migration Room de la version 1 à 2 ajoute le champ `progressive` avec la valeur par défaut 0 pour préserver les transferts existants. Les versions 0.3.0 à 0.4.3 utilisent le schéma 2. La version 0.4.4 utilise le schéma 3 pour les numéros de piste, l’ordre manuel, l’identification des playlists téléchargées et les fichiers et dossiers en attente de restauration. En 0.4.5, la migration automatique vers le schéma 4 ajoute `pinned` et `modifiedAt` aux playlists. La valeur 0 désigne une date inconnue et évite d’attribuer la date de la mise à jour aux anciennes listes. La version 0.5.0 passe au schéma Room 5. La migration conserve les fiches et références existantes, puis ajoute les liens enregistrés, les champs d’organisation, les règles, les sources suivies et les données de lecture.

Pour la récupération, place des MP3 et des MP4 de test à la racine et dans les sous-dossiers des deux répertoires. Lie les répertoires dans l’ancienne version, marque un favori et ajoute des fichiers hors de Kava. Mets à jour, contrôle les deux filtres, les images, le favori et le nombre de titres après deux démarrages. Sur cet émulateur dédié, désinstalle ensuite Kava, réinstalle la nouvelle version, autorise de nouveau les deux dossiers et compare les empreintes des fichiers avec celles du départ.

Pour vérifier l’écoute écran verrouillé, ajoute `KAVA_SCREEN_OFF_SECONDS=65` à un scénario `audio`, `video`, `promote` ou `temporary` sur un émulateur de test dont le déverrouillage par balayage est activé, sans code. Le script éteint l’écran, mesure l’avancement du lecteur et les octets reçus puis teste la pause et la reprise sur l’écran verrouillé.

Sur un émulateur de test en portrait sans compte Instagram, l’argument facultatif `kavaInstagram=yes` lance `InstagramLoginTest` avec la page publique de connexion. Ce test nécessite Internet et vérifie que les deux champs sont accessibles au toucher après le logo. Il ne lit et ne saisit aucun identifiant.

Pour vérifier la réutilisation de la session sur cet émulateur, lancer `InstagramSessionTest` avec `kavaInstagramRestart=prepare`, arrêter le processus, puis relancer le test avec `kavaInstagramRestart=verify`. Pour `InstagramAudioTest`, préparer [les fichiers de test hors ligne](plateformes.md#vérification-hors-ligne) et copier `picture.mp4`, `direct.mp4`, `silence.mp4` et `sound.m4a` dans `files/story-test/` du profil de débogage de l’émulateur. L’argument `kavaStoryAudio=yes` active le test du moteur et de FFmpeg avec une réponse simulée et une session fictive. Vérifier que les MP4 avec son sont publiés à l’identique dans MediaStore et qu’aucun fichier silencieux n’y apparaît.

L’argument d’instrumentation facultatif `kavaHttps=yes` teste l’analyse, la lecture et la sauvegarde temporaire des exemples publics MP4 et MP3 de MDN. Les fichiers de test restent dans les dossiers privés de l’application et sont supprimés après le test.
