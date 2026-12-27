# Plateformes compatibles

Dans **Téléchargements**, ouvrir **Plateformes compatibles** puis choisir **Vérifier les 1 031 plateformes**. Kava relance yt-dlp et actualise les compteurs. La recherche accepte un nom, un domaine ou un lien. Cliquer sur un compteur filtre la liste. Ouvrir une ligne affiche les types de liens associés au service. **Analyser ce lien** revient au téléchargement pour examiner l’adresse collée.

![Vérification des plateformes et résultats des trois essais vidéo](images/kava-0.2-platforms.png)

## Stories Instagram dans la version locale 0.4.10

Sur Windows et Android, une story vidéo partagée s’ouvre seule. **Toutes les stories vidéo disponibles** affiche les vidéos du même compte encore accessibles. Un lien **À la une** ouvre cette collection seulement. Les identifiants des vidéos fixent le choix même si la liste change. Une vidéo expirée peut manquer au transfert. Les photos sont exclues.

Pour une story individuelle, coller le lien puis choisir **Télécharger en MP4**. Kava présélectionne la vidéo avec son, même si le réglage habituel est MP3. La vidéo et sa piste d’origine sont conservées dans un seul MP4 par story. Le moteur assemble les pistes séparées ou change le conteneur si nécessaire, sans réencoder les pistes compatibles.

Les stories signalées comme contenant une musique ajoutée sur Instagram ou dépourvues de piste exploitable restent décochées, même avec **Tout sélectionner**. Avant d’indiquer qu’une story est terminée, Kava vérifie que le fichier contient un signal audio. Une piste absente ou entièrement silencieuse empêche la validation. Kava n’ajoute aucun son de remplacement. Le contrôle ne mesure ni l’intelligibilité ni la qualité du son.

Si la plateforme demande de s’identifier, utiliser **Se connecter à Instagram** ou **Réglages → Comptes connectés**. Kava réutilise la session locale après un redémarrage tant qu’elle reste valide. La déconnexion se fait dans les réglages. L’accès reste soumis aux autorisations du compte et aux éventuelles vérifications demandées par Instagram. Utiliser uniquement des médias dont le téléchargement est autorisé.

### Vérification hors ligne

Après la préparation des outils Windows, `pwsh -File scripts/test-instagram-audio.ps1` utilise les exécutables livrés avec Kava, une page simulée et le signal de test de `public/sample-tone.wav`. Il compare les empreintes des pistes avant et après assemblage pour un MP4 direct, un MOV, des pistes séparées et une collection mixte. Les médias de test se trouvent dans `target/instagram-audio/`. Après une compilation Android, `python3 -B scripts/test-instagram-stories.py` vérifie l’extracteur commun avec le moteur intégré à l’APK.

## Comment lire le résultat

Chaque service entre dans une seule des trois catégories de compatibilité. Le compteur **Tous** affiche leur somme. Voici le relevé du 22 décembre 2026 à 02 h 47 UTC avec yt-dlp 2026.12.12, sans historique personnel.

| État | Services | Ce qu’indique le contrôle |
| --- | ---: | --- |
| Sans incident signalé | 925 | Le moteur reconnaît les types de liens répertoriés et Kava ne relève pas d’incident. L’accès à un média précis peut encore varier. |
| À surveiller | 8 | Un type de lien a un incident connu, manque dans le moteur ou ne correspond plus à son exemple. Un échec récent du service peut aussi déclencher cette alerte. |
| Indisponibles | 98 | Tous les types de liens répertoriés sont absents du moteur ou signalés en échec par yt-dlp. |
| **Tous** | **1 031** | **La vérification du catalogue a couvert chaque service.** |

**Tests réussis sur ce PC** est un filtre indépendant. Il regroupe les services pour lesquels un essai vidéo, une analyse ou un téléchargement a récemment réussi. Les trois essais de détection de formats ont réussi sur YouTube, X et Instagram. Le profil Instagram est signalé en échec par yt-dlp. Instagram figure donc à la fois dans **À surveiller** et dans **Tests réussis sur ce PC** pour la publication vérifiée.

Au collage, Kava affiche le diagnostic du type de lien lorsqu’il est identifiable. Une alerte laisse l’utilisateur tenter l’analyse. Les services inconnus, les adresses refusées par le moteur et les contenus protégés ont des messages distincts.

## Ce que vérifie Kava

1. À l’ouverture, Kava lance en arrière-plan la [commande de yt-dlp](https://github.com/yt-dlp/yt-dlp#general-options) `--list-extractors --batch-file` sur des exemples synthétiques intégrés à l’application. Le moteur associe les exemples aux types de liens qu’il reconnaît, sans ouvrir ces adresses. Le fichier de travail est temporaire. Le contrôle manuel relance cette même commande.
2. Sur les 1 755 entrées du moteur de référence, 15 sont techniques ou servent à refuser certaines adresses. Kava a validé 1 732 exemples avec leur gestionnaire attendu et confirmé la présence des 8 lecteurs intégrés dépourvus d’adresse autonome. Ces 1 740 entrées se regroupent en 1 031 services.
3. Le moteur local signale les entrées en panne. Kava complète ce relevé avec la [liste publique de yt-dlp](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md) lors d’une vérification manuelle ou à l’ouverture si les mises à jour automatiques sont autorisées. Ce relevé comptait 134 types de liens signalés en échec. Les adresses de la bibliothèque restent sur l’appareil. L’échéance de sept jours des mises à jour des outils est indépendante.
4. **Essais vidéo → Tester les 3 vidéos** contacte trois publications publiques fixes sur YouTube, X et Instagram sans cookies du navigateur, sans utiliser de compte et sans enregistrer de fichier. **Tester aussi à l’ouverture** lance cet essai réseau facultatif au maximum une fois par jour. Les [essais de téléchargement et de lecture](ameliorations-kava.md#essais-sur-des-sources-publiques) sont distincts.
5. Les analyses et téléchargements dans Kava affinent le diagnostic. Un accès privé, une suppression, un défaut de connexion ou une erreur locale de conversion ne suffisent pas à déclarer une panne. Un nouveau téléchargement réussi sur le même type de lien lève une alerte de transfert. Une analyse réussie seule ne prouve pas la reprise d’un transfert.

Le suivi des services conserve localement les types de liens, résultats et dates. Il ne conserve ni les adresses collées ni les titres. Les analyses et essais vidéo restent valides 24 h, les téléchargements réussis et les incidents publiés 48 h, les erreurs de service observées 6 h. La file et la bibliothèque gardent leur propre historique. En cas de vérification incomplète, Kava le signale et conserve les données encore valables.

## Logos et domaines

Le [registre des sources](platform-logos.csv) contient une ligne par service. Les icônes viennent des sites et applications des éditeurs, de leur documentation ou de leurs comptes publics. Le registre conserve l’adresse de provenance, le fichier et son empreinte SHA-256. Ces icônes servent à identifier la source. Les marques appartiennent à leurs titulaires.

- 996 services ont une image locale, dont les douze services principaux. Les 996 fichiers ont été décodés dans Edge.
- 35 services utilisent un pictogramme neutre. Une identité fiable n’a pas pu être confirmée pour ces services. Les champs d’image de leurs lignes sont vides.
- 113 domaines secondaires redirigent vers le même nom de service dans Kava. Cette association s’effectue sans requête réseau. Les sous-domaines sont comparés par segments entiers.

Les logos et noms du catalogue accompagnent la version de Kava. Les vérifications de démarrage adaptent l’état des types connus à la version du moteur installée. Un site ajouté ultérieurement au moteur peut être analysable avant d’avoir sa propre fiche dans le catalogue.

## Rejouer les contrôles

À la racine du dépôt, installer les dépendances puis préparer les outils avec `npm run runtime:windows` sur Windows x64.

| Commande | Portée |
| --- | --- |
| `npm test` | Couverture du catalogue, logos, états, variantes de liens et durées de validité |
| `npm run test:platforms:offline` | Vérification du moteur préparé, de toutes les entrées et des exemples, sans réseau |
| `npm run test:platforms` | Même contrôle, avec lecture du rapport public et détection des formats des trois vidéos |
| `npm run preview:platforms` | Aperçu limité à cet ordinateur, avec de vrais contrôles de plateformes. Les téléchargements et la bibliothèque y sont simulés. |
| `npm run test:browser` | Parcours de l’interface, filtres, erreurs, reprise et sélection des MP4 en mode expert avec pont de bureau simulé |
| `npm run test:download` | Essai local de bout en bout avec médias synthétiques, yt-dlp, FFmpeg et FFprobe |
| `npm run test:sources` | Téléchargement facultatif de quatre fichiers d’essai temporaires et ouverture dans le lecteur |
