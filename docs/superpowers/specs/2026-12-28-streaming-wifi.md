# Écouter et regarder sur le réseau local

## Choix validé

Dans **Mes appareils → Streaming**, chaque appareil choisit les titres et playlists qu’il rend lisibles sur son correspondant associé. La sélection est modifiable et révocable. L’autre appareil parcourt les titres autorisés dans sa bibliothèque et choisit quand démarrer. Il n’y a ni téléchargement enregistré, ni démarrage automatique.

Dans la bibliothèque du téléphone, la connexion fait apparaître **Tout**, **Sur ce téléphone** et **PC uniquement**. Sur Windows les filtres symétriques distinguent les titres du PC et du téléphone. La provenance reste visible. Les miniatures des vidéos et pochettes disponibles se chargent à la demande, y compris avant la lecture. Elles restent limitées à la sélection autorisée. Un fichier déjà présent et identifié de façon fiable est lu localement. Un simple lien internet et deux fichiers homonymes ne suffisent pas à identifier une copie. Déconnecter l’appareil retire ses titres de la vue et rend la bibliothèque locale immédiatement utilisable.

## Approches

L’envoi ponctuel actuel sert aux copies ou au passage de la file. Il ne répond pas au besoin d’un catalogue disponible à la demande. L’ouverture permanente de toute la bibliothèque exposerait des médias non choisis. La sélection explicite retenue combine accès immédiat et maîtrise des titres visibles.

## Comportements à préserver

La section **Envoyer** et les règles existantes d’**Accès** restent indépendantes. La nouvelle sélection de streaming seule n’autorise aucune copie proposée par Kava, synchronisation, écriture ou diffusion directe PC → TV. Les fichiers restent sur leur appareil d’origine. Les deux applications doivent être joignables sur le même réseau privé. La lecture sollicite des plages d’octets et un tampon en mémoire. Les formats dépendent du décodeur du destinataire. Conserver la recherche, les filtres audio et vidéo, la file et les lecteurs réduits. Toute interruption ou révocation doit empêcher de continuer à demander le fichier. Les informations nécessaires à la lecture ne doivent pas être exportées comme des médias locaux.

## Mise en œuvre

Réutiliser la liaison HTTPS avec authentification par appareil et certificat du PC déjà vérifié. La lecture d’un fichier sur le téléphone passe par les requêtes du téléphone vers le PC. Aucun serveur public, nouvel accès Internet ou ouverture de port sur le téléphone. Limiter les références distantes à l’appareil et à la version du média. Garder le choix du téléphone dans son profil privé. Le téléphone garde la maîtrise de la disponibilité et de l’arrêt de ses fichiers. Ne rien changer à Chrome ni à Google Cast.

## Vérifications

Tester avec des profils isolés et des médias de synthèse. Vérifier les lectures audio et vidéo dans les deux sens, la recherche dans le temps, les sélections, l’absence de copie ou de transfert, les doublons, le retrait des droits et la perte de connexion. Ne pas agir sur les appareils personnels.
