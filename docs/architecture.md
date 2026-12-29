# Architecture de Kava

L’interface React et le service Rust communiquent dans une application Tauri 2. Le serveur de développement Vite écoute uniquement sur la boucle locale. Le client distribué lit ses ressources embarquées.

## Repères dans le dépôt

| Composant | Fichiers actifs | Responsabilité |
| --- | --- | --- |
| Interface | `src/main.tsx`, `src/App.tsx`, `src/components/layout` | Navigation réductible, largeur mémorisée, ouverture maximisée et mini-lecteur |
| Téléchargements | `src/pages/Downloads`, `src/store/queueStore.ts`, `src-tauri/src/worker.rs` | Analyse, choix des flux, suivi et contrôle des tâches |
| Bibliothèque | `src/pages/Library`, `src/store/libraryNavigation.ts`, `src/store/libraryStore.ts`, `src-tauri/src/commands/mod.rs` | Recherche, listes virtualisées, dossiers et synchronisation |
| Lecture | `src/components/player`, `src/lib/audioPlayback.ts`, `player.rs`, `player/transport.rs`, `video.rs` | Audio mpv ou HTML, vidéo directe ou adaptée, commandes multimédias |
| Données | `db.rs`, `state.rs`, `artwork.rs`, `media/mod.rs` | SQLite, état actif, pochettes, métadonnées et formats |
| Conversion | `src/components/conversion`, `src/lib/conversionPicker.ts`, `src/lib/conversion.ts`, `conversion.rs`, `conversion_plan.rs` | Validation, exécution FFmpeg et historique |
| Réglages | `src/pages/Settings`, `src/store/runtimeHealthStore.ts`, `runtime.rs`, `runtime/`, `diagnostics.rs` | Préférences, contrôle des outils et mises à jour |
| Frontière native | `main.rs`, `commands/mod.rs`, `process.rs`, `path_utils.rs`, `recycle.rs` | Commandes, validation des chemins, processus enfants et Corbeille |

Les chemins Rust courts sont relatifs à `src-tauri/src`. Plusieurs composants de `src/features` et l’ancien `LibraryPlayerPane` ne sont pas montés. Les utilitaires de choix des formats de `src/features/analysis` restent utilisés.

## Parcours d’un téléchargement

1. L’interface analyse une URL HTTP ou HTTPS. Le service refuse les identifiants intégrés, les caractères de contrôle et les entrées trop longues. Il normalise la radio YouTube pour une vidéo seule, tout en préservant les sélections explicites de playlist.
2. yt-dlp retourne les métadonnées et les flux disponibles. L’interface propose les réglages courants ou un choix détaillé. L’analyse évite un deuxième appel lorsqu’elle dispose déjà des informations requises.
3. SQLite conserve la tâche. Le planificateur réserve de un à quatre emplacements, deux par défaut. Une reprise réutilise le préfixe du travail précédent et vérifie les outils de conversion avant une extraction audio.
4. Le service lance yt-dlp avec des arguments séparés et lit simultanément la progression et les erreurs. Les transitions sont enregistrées immédiatement. Les écritures intermédiaires sont espacées d’environ deux secondes. Certaines erreurs transitoires permettent une seconde tentative.
5. La sortie définitive doit être signalée par `after_move`, correspondre au travail et au dossier attendus, avoir un format admissible et contenir des données. La présence d’un fichier temporaire ne suffit jamais. Pour une playlist, tous les éléments sélectionnés doivent être présents avant le renommage.
6. Le nom final est choisi sans écraser de fichier existant. Une tâche réussie peut disparaître de la file tout en restant dans la bibliothèque. Au redémarrage, les tâches interrompues sont signalées et peuvent être relancées explicitement.

Les téléchargements et les conversions utilisent `src/store/jobFeed.ts`. Le premier chargement établit un historique. Les changements reçus pendant une lecture sont rejoués sur la réponse, même en cas de suppression. Les mises à jour de progression conservent la liste des tâches terminées. Un classement en playlist transmet un ensemble ordonné d’identifiants, vérifie la sélection, applique une transaction et renvoie les changements de la file dans un seul événement.

## État des plateformes

Le [guide des états](plateformes.md) précise leur interprétation. `src/data/platformIndex.ts` regroupe les extracteurs du catalogue en services et associe les alias aux noms d’hôtes. Les images proviennent du dossier local `public/platforms`. Le choix du fichier repose sur le registre interne. Une URL collée ne peut pas imposer le chemin de l’icône.

Au démarrage et sur demande, `system_check_platforms` exécute `yt-dlp --list-extractors --batch-file`. Le fichier temporaire provient de `src-tauri/src/runtime/platform-cases.json`, embarqué dans Kava à la compilation. Chaque exemple doit être reconnu par le gestionnaire attendu. Une correspondance avec le seul gestionnaire générique est insuffisante. Pour un lecteur intégré dépourvu de motif d’adresse, le contrôle porte sur sa présence. Le relevé est complété par les incidents publiés par yt-dlp lorsque leur consultation est activée. Les deux contrôles ont chacun une limite de temps. Le résultat d’un contrôle valide reste utilisable si l’autre échoue. `system_probe_platforms` est une vérification distincte, réservée aux trois liens publics fixes et déclenchée sur action ou après activation de l’option quotidienne.

`src/lib/platformChecks.ts` charge le suivi de manière différée. `src/store/platformHealthStore.ts` associe les observations récentes au type de lien, quand il peut l’identifier. Les réalisations précédentes sont datées à partir de la création de la tâche, car le classement d’un fichier peut modifier la date de sa dernière édition. La file ne signale que les transitions réelles vers une réussite ou une erreur de service. `src/lib/platformHealth.ts` calcule les statuts pour le catalogue, la saisie et les formulaires de téléchargement. Les trois catégories de compatibilité couvrent tous les services. Un filtre distinct rassemble les réussites locales. Un succès sur une vidéo ne lève pas une alerte sur une playlist.

## Bibliothèque et stockage

La gestion des playlists utilise un état commun aux téléchargements et à la bibliothèque. L’initialisation et les écritures passent par `src/store/playlistStore.ts`. La commande `library_edit_playlist` reçoit la seule opération demandée. Le moteur relit ses données sous verrou, applique une transaction, renvoie l’identifiant, le libellé et la date, puis l’interface actualise les éléments concernés. Une erreur conserve la collection précédente et la saisie en cours. Les identifiants ordonnés de chaque playlist déterminent les appartenances. Une même fiche peut figurer dans plusieurs listes. `PlaylistEdit::Classify` applique les ajouts et retraits demandés dans une transaction. La colonne de playlist du fichier reste un repère pour les anciennes vues. La destination choisie avant la fin d’un transfert reste séparée du classement des fichiers disponibles.

Le schéma SQLite 2 complète `downloads`, `download_meta`, `library_cache`, `library_favorites`, `library_folders`, `library_playlists`, `prefs` et `conversions`. La [migration de la version 0.4.11](windows-packaging.md#données-et-récupération) crée une sauvegarde vérifiée. Les tables `saved_links`, `collection_sources` et `collection_entries` enregistrent les références durables et l’ordre de la source. `media_tags`, `library_details`, `missing_media`, `transfer_destinations` et `library_options` séparent les données lues, les corrections et les décisions de classement. L’index des sous-titres et chapitres s’active à la demande. Les abonnements sont locaux.

- Le premier affichage lit les téléchargements et l’index SQLite avant de parcourir le disque. Les vues déjà visitées conservent leur état de recherche et de défilement.
- `library_sync` reçoit le dernier identifiant de révision. Une réponse sans champ `items` conserve les données locales. Une liste vide explicite les efface. Un changement local pendant la requête invalide la réponse obsolète.
- L’énumération du disque utilise un thread de travail distinct. Aucune limite arbitraire de profondeur n’est imposée. Les fichiers de préparation et les liens symboliques sont écartés. Les dossiers qui se chevauchent ne créent pas de doublons de chemin.
- Symphonia lit les métadonnées courantes dans le processus. FFprobe complète les conteneurs où ces informations sont manquantes. Les lectures sont limitées à trois en parallèle. Un passage sur des fichiers inchangés évite de réécrire leurs lignes.
- Les images intégrées sont dédupliquées dans `artwork`. L’index des images voisines est construit une fois par dossier. Les vidéos visibles sans image exploitable utilisent une image extraite avec FFmpeg, y compris pour les clips de moins de 1,5 seconde. Deux extractions au maximum peuvent se dérouler simultanément. L’échantillonnage cherche un cadre non noir pendant cinq secondes au plus, puis essaie le début du clip. La matrice de rotation et la forme des pixels sont prises en compte.
- Les favoris sont locaux. Une playlist conserve une liste ordonnée d’identifiants. Les modifications d’association, les retraits groupés et les changements de dossier utilisent des transactions. Le système de fichiers et SQLite restent deux systèmes distincts. Une annulation de Windows après un déplacement partiel peut nécessiter une nouvelle analyse et une restauration depuis la Corbeille.
- La migration d’une base historique crée une copie SQLite et la contrôle avant de modifier le schéma. Une base d’une version ultérieure est refusée.

## Liens, réseau local et appareils

`src-tauri/src/online.rs` valide la page durable et l’identité du média. Le lecteur demande une session au moment de l’ouverture. `online/streams.rs` résout les pistes et conserve les données de lecture en mémoire. En l’absence de piste vidéo avec son intégré, `online/streams/split.rs` cherche des pistes audio et vidéo compatibles du même média. Il privilégie une variante HLS avec son groupe audio et peut construire un manifeste DASH à partir des index MP4. Les adresses temporaires sont représentées par des identifiants de session. Le protocole `kavastream` sert les plages demandées à WebView2. Pour HLS et DASH, Shaka Player décode le manifeste et utilise le même intermédiaire Rust pour les requêtes réseau autorisées. Le lecteur ferme la session quand l’utilisateur change de titre. Il garde sa session si une copie est enregistrée pendant la lecture. Un identifiant de transfert ne suffit pas pour réutiliser des octets après réparation d’un lien.

Le [connecteur Chrome](chrome.md) reçoit une sélection explicite sur le PC. Dans une application Web installée où Chrome n’affiche pas le panneau, `chrome/worker.js` ouvre une fenêtre du panneau liée à l’onglet d’origine. Un changement de page invalide l’analyse.

Le [service de liaison](appareils.md) utilise un serveur HTTPS distinct, une invitation à usage unique, une comparaison sur les deux écrans et des droits séparés par appareil. `nearby/adapters.rs` privilégie les interfaces physiques actives du PC. Android utilise le réseau local qui correspond à l’adresse proposée. Les décisions d’import, les conflits et la révocation s’appliquent au destinataire.

**Lecture locale entre appareils.** `nearby/catalog.rs` projette séparément les droits de lecture et de copie pour chaque appareil. Android lit le catalogue fiche par fiche avec `NearbyCatalogReader.kt`. Une fois la liaison mémorisée, seul un catalogue complet et valide remplace la dernière version conservée. Media3 utilise des plages HTTPS après vérification de la version et des droits. Dans le sens inverse, `NearbyPhoneService.kt` conserve un partage explicite en arrière-plan. Le téléphone ouvre lui-même les connexions HTTPS au PC, annonce la sélection et attend les demandes de plages ou de miniatures. `nearby/phone.rs` limite la session à ce téléphone et à ce point d’écoute. Il ne crée ni fichier multimédia ni tâche de transfert. WebView2 n’obtient que des identifiants temporaires pour les images et les lecteurs. Chaque modification invalide les titres retirés ou remplacés. Une demande déjà envoyée pour un fichier conservé reçoit un nouvel identifiant. Le serveur expire un partage sans activité après 25 secondes.

**Bibliothèque automatique.** Une autorisation par appareil suit les fichiers locaux disponibles et conserve les exclusions. Windows recalcule le catalogue lors des requêtes conditionnelles. Android observe Room et publie les fichiers vérifiés par groupes pendant la session explicite. Les deux extrémités recontrôlent l’accès et l’identité du fichier lors des lectures. Une ancienne sélection reste manuelle.

**Images distantes.** Une révision de pochette est indépendante de l’identifiant de lecture. Les profils mémorisés réutilisent leurs images après validation du catalogue actif. Windows utilise une base SQLite privée dans `nearby/posters.rs`. Android utilise `NearbyArtworkCache.kt` dans le cache de l’application. Les clés sont propres à chaque association et ne permettent pas de lire un fichier. Les caches sont limités en taille et en nombre d’images. Le téléphone sert une image locale ou une image déjà en cache, sans communiquer le chemin, l’URL ou la session de la source.

La [diffusion Cast](cast.md) part d’Android ou de Windows. Android pilote directement le récepteur et peut lui fournir un lien public compatible ou un accès au média et à ses sous-titres. La commande depuis Windows passe par le Web Sender dans Chrome. `nearby/sender.rs` isole les commandes sur la boucle locale. `nearby/cast/desktop.rs` limite l’accès réseau à un seul fichier de la bibliothèque après mise en pause du PC. La TV ne reçoit aucun accès au catalogue.

## Lecteurs et conversion

Le lecteur audio garde un seul processus mpv sous Windows. Un thread dédié communique par un canal nommé, regroupe les propriétés et limite le délai de réponse. La lecture HTML sert de secours et prend en charge les liens. Les réglages de niveau et de vitesse sont appliqués au décodeur en cours. Pour la musique locale, mpv peut préparer le titre suivant. La première piste baisse puis la suivante remonte quand un fondu est demandé. Les albums lus dans l’ordre peuvent rester continus. Les contrôles clavier et système, la barre du lecteur et le mini-lecteur partagent la même file. L’ordre aléatoire est calculé à l’avance. Lors d’une recherche en pause, le lecteur conserve la position demandée jusqu’à la reprise pour éviter un décalage lié au tampon audio.

La vidéo privilégie la lecture directe depuis un chemin local autorisé. En cas d’incompatibilité, FFmpeg produit du MP4 fragmenté H.264 et AAC si une piste son existe. Le lecteur WebView2 demande des blocs de 256 Kio au maximum et limite son avance de lecture. Le mode adapté vise au plus 1 920 × 1 080, sans modifier le fichier. Si la lecture directe ne décode que le son malgré la présence d’une piste vidéo, le lecteur bascule vers ce flux adapté. Une recherche hors tampon ouvre une nouvelle session. Les sous-titres texte intégrés compatibles sont fournis en WebVTT.

Les positions vidéo et celles des audios longs sont stockées dans le profil du lecteur, avec un maximum de 200 entrées. La reprise audio est proposée pour les enregistrements de dix minutes ou plus. La lecture normale d’une nouvelle piste commence au début.

Le sélecteur de conversion réutilise la bibliothèque déjà chargée et son index de recherche. Le détail des pistes est demandé pour le seul fichier choisi. Les choix de playlist, de dossier et de source reposent sur leurs identifiants. En un passage sur les résultats de recherche, chaque compteur applique tous les autres filtres. Une liste virtuelle limite les vignettes aux lignes affichées. Les filtres de la conversion courante sont transmis au sélecteur lors d’un changement de média, puis oubliés à la sortie de l’éditeur.

FFprobe identifie les pistes, la pochette, les chapitres et les formats possibles. L’interface distingue le réencodage vidéo, la conversion audio et le changement de conteneur. Rust valide à nouveau les choix à l’exécution. La file traite les travaux en série. La sortie reste temporaire jusqu’à la réussite de FFmpeg, avec protection du chemin source et numérotation des doublons par défaut. La lecture depuis l’historique se fonde sur le chemin de sortie définitif après indexation.

Les listes de choix conservent le comportement clavier du contrôle HTML. Le style commun de `src/styles/choices.css` s’applique au menu ouvert sur les versions de WebView2 compatibles avec `appearance: base-select`. Sur les versions plus anciennes, le menu système reste disponible.

## Navigation et lecture

La vue de la bibliothèque conserve ses filtres, la sélection et le repère de défilement. Le panneau gauche accepte le glissement, les flèches, Début et Fin. Entrée et le double-clic rétablissent la largeur automatique. Sous 761 px, l’ouverture se fait par-dessus le contenu. Les listes longues utilisent des lignes virtualisées. L’écran de lecture vidéo occupe l’espace central et conserve la navigation. Dans la file de lecture, faire glisser la poignée d’un titre à venir ou placer le focus sur son titre et utiliser Alt + haut ou Alt + bas. La croix retire le titre de la file.

La fenêtre principale utilise [le glisser-déposer HTML de Tauri](https://v2.tauri.app/reference/config/#dragdropenabled). Le point d’entrée bloque la navigation involontaire vers les fichiers déposés. Les liens restent acceptés dans le champ prévu. Le mini-lecteur peut être activé manuellement. En lecture audio, sa bascule automatique intervient sous 640 px de largeur ou 420 px de hauteur, sauf si l’utilisateur vient de la refuser.

## Maintenance en arrière-plan

1. Une fois les préférences chargées, `App.tsx` laisse 4,5 secondes à l’ouverture, puis appelle `system_maintenance`. Sans autorisation automatique, seul le dernier état local est consulté. Une échéance permet aussi de vérifier une application qui reste ouverte.
2. `runtime/maintenance.rs` relit l’état sur disque et sérialise les changements. `automatic` respecte le calendrier, `status` lit le cache, `check` interroge les sources sans installer et `install` force le contrôle et l’actualisation. Le service lit l’option enregistrée en base. Un canal Tauri transmet la progression sans boucle d’interrogation.
3. `runtime/release.rs` limite les origines, les noms, les architectures, les volumes transférés et les durées. Une archive validée fournit seulement les exécutables attendus, extraits via la sortie standard du tar Windows. FFmpeg et FFprobe sont vérifiés ensemble. Le catalogue livré est issu de `yt-dlp --list-extractors`. Il peut différer d’un yt-dlp actualisé depuis.
4. `runtime/managed.rs` publie un jeu validé par remplacement atomique du fichier de sélection. Les anciennes tâches conservent leurs chemins. Une paire incomplète est écartée en entier. `runtime/install.rs` traite séparément les installateurs signés de Kava et leur nouvelle vérification à la fermeture. Voir les [limites et conditions de distribution](windows-packaging.md).
5. La mise à jour des outils conserve une chaîne de confiance fondée sur les dépôts amont et les empreintes publiées sur GitHub. Les installateurs automatiques de Kava exigent en plus une signature liée au nom et à la version.

## Contrôles de sécurité

Les autorisations de la fenêtre sont définies dans `src-tauri/capabilities/main.json`. La [configuration Tauri](https://v2.tauri.app/security/capabilities/) et la [politique de contenu](https://v2.tauri.app/security/csp/) complètent les validations Rust. Les ressources locales sont autorisées à la demande, avec une portée distincte pour le cache d’images. Les médias locaux traités par FFmpeg utilisent des protocoles limités. Les services distants peuvent encore recevoir une requête pour une vignette HTTPS.

Les URL des téléchargements et les chemins des médias restent inscrits dans la base locale. Éviter de partager les bases, les sauvegardes ou les journaux sans relecture. Les bibliothèques de développement et les moteurs externes ont des cycles de mise à jour distincts. Voir le [guide de livraison](windows-packaging.md).
