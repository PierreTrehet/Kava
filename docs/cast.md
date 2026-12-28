# Diffuser avec Google Cast depuis Kava

## Depuis Windows

1. Connecte le PC et la TV au même réseau privé de confiance. Ouvre dans la bibliothèque un fichier audio ou vidéo terminé, par exemple un MP3 ou un MP4 avec vidéo H.264 et son AAC.
2. Dans le lecteur, clique sur **Diffuser avec Google Cast**. Vérifie le Wi-Fi ou l’Ethernet proposé, puis clique sur **Choisir la TV dans Chrome**.
3. Dans l’onglet ouvert par Kava, clique sur **Choisir le téléviseur** et sélectionne le récepteur. Annuler ce choix laisse la lecture du PC intacte. Une fois la TV choisie, Kava met le PC en pause avant de transmettre le fichier à la position courante.
4. Garde l’onglet ouvert pour mettre en pause, reprendre ou changer de position. Choisis **Arrêter et revenir au PC** dans Chrome ou **Arrêter la diffusion** dans Kava. Le titre reste en pause sur le PC à la dernière position connue.

Google Chrome doit être installé et avoir accès à Internet pour charger le [lecteur émetteur de Google Cast](https://developers.google.com/cast/docs/web_sender/integrate). L’extension Kava et le téléphone sont facultatifs. Cette commande concerne un seul fichier local compatible. Un lien seul, une copie en cours et les sous-titres externes du PC ne sont pas proposés. Le changement de titre met fin au partage.

L’onglet de commande communique avec Kava sur le PC. La TV reçoit une adresse HTTP temporaire sur le réseau privé. Le [SDK Web de Google](https://developers.google.com/cast/docs/reference/web_sender/chrome.cast.Receiver) ne communique pas l’adresse IP du téléviseur. Kava limite donc la lecture au premier appareil du sous-réseau qui présente une requête de média valide pour cette adresse. À la fermeture de l’onglet ou si sa connexion est perdue, l’accès est coupé à l’arrêt de la séance ou à l’expiration de son délai de renouvellement.

## Depuis Android

Ouvre un titre audio ou vidéo, puis touche l’icône **Diffuser avec Google Cast** dans le lecteur. Sélectionne la TV affichée par son nom. Si la BRAVIA apparaît, choisis-la comme tout autre récepteur. Sa présence et les formats lisibles dépendent du modèle, du micrologiciel et du réseau.

### Préparer la séance

- Connecte le téléphone et le récepteur au même réseau Wi-Fi privé de confiance, avec les échanges entre appareils autorisés. Active Google Cast sur la TV et vérifie les services Google Play du téléphone.
- Dans une file de plusieurs titres, **Continuer avec la file** autorise l’enchaînement. Décoche cette option pour t’arrêter à la fin du titre. L’ordre, les déplacements, le mode aléatoire et la répétition restent pilotés sur le téléphone.
- Pour un fichier SRT ou VTT déjà actif dans le lecteur, coche **Inclure les sous-titres actifs** avant de choisir la TV. Kava envoie le texte recalé au format WebVTT. Le style d’affichage dépend du récepteur. Les pistes fournies par celui-ci se choisissent aussi dans le panneau Cast.
- Le mode discret masque le titre et l’artiste envoyés à la TV. Il laisse le contenu visible et audible. Un récepteur qui lit un lien public en connaît l’adresse.

### Lire une vidéo du PC directement sur la TV

Par défaut, le téléphone reçoit le média du PC et le transmet à la TV. Pour qu’une vidéo aille directement du PC à la TV, il faut deux autorisations. Laisse le PC et le téléphone connectés au réseau de la TV pendant toute la séance.

1. Dans Kava Windows, ouvre **Mes appareils → Accès**, partage les titres souhaités et active **Lecture depuis le PC**. Dans **Appareils**, choisis **Autoriser la TV** sur la fiche du téléphone associé. Cette autorisation dure jusqu’à sa révocation ou jusqu’à la modification ou l’arrêt du partage.
2. Sur le téléphone, ouvre **Mes appareils → Mon PC**, sélectionne une vidéo partagée et choisis **Lire depuis mon PC**. Dans le lecteur, ouvre **Diffuser avec Google Cast** et active **Du PC directement à la TV**. Ce choix concerne une vidéo terminée au format MP4, M4V ou WebM. Les envois ponctuels et les pistes audio utilisent le relais du téléphone.
3. Si besoin, touche **Choisir un SRT ou VTT pour la TV** et sélectionne sur le téléphone un fichier en UTF-8. Le téléphone en garde uniquement le texte horodaté pour la séance. Tu peux le retirer avant de choisir la TV. Cette action ne crée aucune fiche dans la bibliothèque du téléphone.
4. Vérifie le nom du récepteur, puis touche-le. Le panneau indique si la vidéo vient directement du PC ou passe par le téléphone.

Le PC sert uniquement la vidéo choisie à l’adresse IPv4 de cette TV, sur le même réseau privé. Le téléphone garde la télécommande, la file et le service des sous-titres externes. L’enchaînement et la répétition du titre entier sont suspendus pour cet envoi. À la fin de la vidéo ou au changement de titre, la diffusion s’arrête. Pour diffuser une autre vidéo, choisis-la de nouveau.

Si le direct est refusé au démarrage, **Passer par ce téléphone** permet de relayer cette seule vidéo. Le téléphone attend ton accord pendant environ 45 secondes. **Annuler** laisse le lecteur en pause. Si une diffusion déjà commencée est interrompue, aucun relais ne démarre automatiquement.

**Couper l’accès TV** sur le PC révoque le direct pour ce téléphone. La lecture depuis le PC garde son autorisation distincte. Le téléphone renouvelle l’accès à la vidéo environ toutes les cinq secondes, y compris pendant une courte pause. Sans renouvellement, le PC coupe l’accès au bout de 16 secondes au plus après le dernier accord. Un arrêt normal demande la fermeture immédiate. Une suspension de la session Cast, une perte de Wi-Fi ou 15 minutes de pause interrompent aussi la diffusion.

### Piloter et revenir au téléphone

Le lecteur local se tait avant que Kava ne demande à la TV de prendre le relais. Le titre démarre à la position courante ou reste en pause. Utilise les commandes du lecteur, du mini-lecteur ou de la session multimédia Android. Le panneau Cast affiche la sortie et son volume si le récepteur le communique.

**Revenir au téléphone** coupe le partage temporaire. Kava reprend sur le téléphone après confirmation de l’arrêt par la TV, en conservant la file et l’état de pause. **Arrêter la diffusion** laisse le lecteur en pause. Un arrêt volontaire ne déclenche aucune alerte de coupure. Si la connexion est réellement interrompue, le message apparaît une fois et ne revient plus au changement de titre. Après une interruption ou si la TV ne répond plus, vérifie le son sur la TV avant de relancer. Le récepteur peut encore disposer de données en mémoire tampon ou continuer à lire un lien public.

## Sources et limites sur Android

| Source | Ce que reçoit la TV |
| --- | --- |
| Fichier du téléphone | Une adresse HTTP locale éphémère pour le seul titre courant. Les fichiers doivent être lisibles avec accès direct aux octets. |
| PC associé, relais ordinaire | Le téléphone relaie uniquement le média partagé. Il continue à contrôler la liaison protégée avec Kava Windows. |
| PC associé, vidéo directe autorisée | Le PC ouvre un accès local temporaire à cette seule vidéo, limité au récepteur choisi. La TV peut lire des plages d’octets pour avancer ou reculer. |
| Média en ligne | Une adresse HTTPS directe, publique et stable. Les manifestes HLS et DASH à la demande sont vérifiés avant transmission. Les pages web, les adresses de session, les pistes nécessitant un assemblage, le direct et les flux protégés ne sont pas proposés comme flux Cast directs. |
| Sous-titres externes autorisés | Une seconde adresse locale limitée au texte du titre sélectionné. |

**Les liaisons locales vers la TV utilisent HTTP sans chiffrement.** La TV connaît l’adresse locale du téléphone ou du PC qui la sert. Chaque ressource a une adresse aléatoire temporaire et n’accepte que le récepteur choisi. La TV ne reçoit ni accès au catalogue, ni chemin de fichier, ni cookie, ni secret d’association. Une autre personne sur un réseau non fiable pourrait observer les données. Évite les réseaux publics ou invités.

Un échec de lecture peut venir du codec, du débit, du réseau, des règles d’accès du site ou de la prise en charge des sous-titres. Essaie une copie locale en MP4 avec vidéo H.264 et audio AAC, ou un MP3. Les manifestes adaptatifs et les pistes texte imposent des règles CORS. [Formats pris en charge par Google Cast](https://developers.google.com/cast/docs/media) et [pistes multimédias et CORS](https://developers.google.com/cast/docs/android_sender/media_tracks).

## Vérifications

Sur Windows, depuis la racine, préparer les outils comme dans le [guide de compilation](../README.md), puis lancer les tests du lecteur et du contrôleur. Le récepteur est simulé et les fichiers de test sont servis sur la boucle locale.

```powershell
npm.cmd run build
cargo build --locked --manifest-path src-tauri/Cargo.toml
npm.cmd run test:cast
```

Avec l’environnement Android de test configuré, exécuter les tests de logique et compiler l’instrumentation.

```powershell
.\android\gradlew.bat -p android :app:testDebugUnitTest --tests "com.kava.mobile.Cast*" :app:compileDebugAndroidTestKotlin :app:lintDebug
```

Pour simuler le récepteur avec ExoPlayer sur Robolectric Android 15, charger le banc facultatif ci-dessous. Sa première exécution télécharge les dépendances de test. Les scénarios utilisent des fichiers de test et des connexions en boucle locale, sans association, contact d’une TV ni appareil Android. Le code du banc est dans `android/app/src/castTest/`.

```powershell
.\android\gradlew.bat -p android -I "$PWD/android/cast-tests.gradle" :app:testDebugUnitTest --tests "com.kava.mobile.CastSimulationTest"
```

Sur un appareil de test dédié, le test instrumenté vérifie la configuration du récepteur, les métadonnées discrètes, une plage d’octets via un fichier temporaire et la révocation en boucle locale. Un second envoi simule la vidéo du PC et vérifie que le téléphone ne partage que les sous-titres sélectionnés.

```powershell
.\android\gradlew.bat -p android :app:connectedDebugAndroidTest "-Pandroid.testInstrumentationRunnerArguments.class=com.kava.mobile.CastHostTest"
```

Pour contrôler le serveur Windows et le client Android ensemble, suis la [procédure d’interopérabilité](appareils.md#vérifier-la-liaison-en-développement) avec l’option `-Cast` seule. L’émulateur dédié joue le rôle du téléphone et du récepteur. Il vérifie les plages d’octets, le contenu de la vidéo entière, le renouvellement et la révocation.

### Recette sur une TV physique

1. Vérifier la découverte du récepteur et relever son nom et son modèle. Annuler une première sélection et vérifier que le téléphone continue la lecture.
2. Essayer une vidéo MP4 puis un MP3 autorisés en partant d’une position intermédiaire. Vérifier pause, reprise, avance, volume, verrouillage du téléphone et notification unique.
3. Essayer une file mixte, modifier son ordre, avancer et revenir. Décocher ensuite l’enchaînement. Contrôler le minuteur, une boucle A–B et la fin du dernier titre.
4. Tester une vidéo publique HLS à la demande puis un fichier avec sous-titres externes activés. Vérifier le décalage, la désactivation et le retour sur le téléphone sans double son.
5. Lire depuis un PC associé via le téléphone. Essayer ensuite le direct avec l’autorisation TV désactivée sur le PC. Vérifier que rien ne se lance avant l’accord sur **Passer par ce téléphone**, puis essayer **Annuler**.
6. Activer l’autorisation sur le PC. Diffuser directement une vidéo avec ses sous-titres depuis une position intermédiaire, puis tester une avance, une pause et une reprise écran verrouillé. Changer de titre et vérifier que la vidéo suivante n’est pas transmise.
7. Refaire la lecture directe et choisir **Couper l’accès TV** sur le PC. Lors d’une autre séance, couper le Wi-Fi du téléphone. Vérifier l’arrêt du partage temporaire, la position retenue et l’absence de reprise automatique sur le téléphone.
8. Terminer avec **Arrêter la diffusion**. Lire plusieurs titres sur le téléphone et rouvrir le lecteur. Vérifier l’absence d’alerte de coupure et la révocation des adresses de la séance.
9. Depuis Windows, tester un MP4 et un MP3 via Chrome. Annuler une première sélection, puis choisir la TV. Contrôler le silence du PC, les recherches, le retour en pause et la fin du partage après fermeture de l’onglet.

### Repères techniques

L’application utilise le SDK Android Google Cast, le Default Media Receiver de Google et un sélecteur Compose connecté à MediaRouter. La session Media3 de Kava conserve la file. Voir [l’intégration Android](https://developers.google.com/cast/docs/android_sender/integrate), [le choix du récepteur](https://developers.google.com/cast/docs/web_receiver) et [la gestion d’une sélection personnalisée](https://developers.google.com/android/reference/com/google/android/gms/cast/framework/SessionManager).

La version du SDK Cast est alignée sur la compilation Android 36. Avant une migration vers le SDK 37, revoir la dépendance MediaRouter et les autorisations du réseau local. [Notes de version Cast](https://developers.google.com/cast/docs/release-notes) et [accès au réseau local sous Android](https://developer.android.com/privacy-and-security/local-network-permission).
