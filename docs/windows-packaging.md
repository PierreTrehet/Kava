# Kava pour Windows x64

Les sources Windows sont en version `0.5.0` et incluent le panneau [Kava pour Chrome 1.2.0](chrome.md) et son connecteur. L’identité Tauri reste `com.kava.desktop`. Les commandes suivantes préparent un poste de développement. La génération de l’installateur constitue une étape distincte.

La [version 0.4.11](https://github.com/PierreTrehet/Kava/releases/tag/v0.4.11) est disponible en MSI et en EXE. Elle est distribuée sans signature Authenticode ni signature de mise à jour Tauri. L’installation des versions suivantes de Kava se fait manuellement. Les mises à jour automatiques des outils multimédias restent disponibles.

## Préparer les outils

Depuis la racine du dépôt dans PowerShell, utiliser Node.js 24, npm, Rust stable, WebView2 et les [prérequis Windows de Tauri](https://v2.tauri.app/start/prerequisites/).

```powershell
npm.cmd ci
npm.cmd run runtime:windows
npm.cmd run test:platforms:offline
npm.cmd run lint
npm.cmd test
npm.cmd run test:browser
npm.cmd run test:library
npm.cmd run test:download
npm.cmd run test:audio
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

`scripts/prepare-windows-runtime.mjs` vérifie les sommes SHA-256 des archives et des exécutables, puis lance chaque outil avec son argument de version. Il conserve les téléchargements dans `target/runtime-cache` et les outils dans `src-tauri/resources/bin/win-x64`. Un exécutable local qui diffère provoque un arrêt. Sauvegarder la copie concernée et vérifier sa provenance avant d’utiliser l’option explicite `npm.cmd run runtime:windows -- --replace` dans le dépôt.

| Composant | Version épinglée | Rôle |
| --- | --- | --- |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12) | 2026.12.12 | Analyse, choix des flux, téléchargement et post-traitement |
| [FFmpeg et FFprobe](https://github.com/GyanD/codexffmpeg/releases/tag/9.1) | 9.1 essentials | Conversion, métadonnées, images et adaptation vidéo |
| [mpv](https://github.com/shinchiro/mpv-winbuild-cmake/releases/tag/20261210) | 20261210 | Audio natif avec canal local |

Seuls ces quatre fichiers figurent dans `src-tauri/tauri.windows.conf.json`. Tauri fusionne cette [configuration spécifique à Windows](https://v2.tauri.app/reference/config/) avec `tauri.conf.json`. Une préparation WSL ne doit pas ajouter de binaire Linux dans le paquet Windows.

## Vérifier le catalogue de plateformes

Les commandes de création des installateurs, avec ou sans signature, vérifient automatiquement le yt-dlp préparé via `scripts/verify-platforms.mjs --offline` avant d’appeler Tauri. Cette vérification fonctionne sans consulter les sites. Les exemples de liens de `platform-cases.json` sont incorporés au programme Rust. Aucun script Node ni fichier de test séparé n’est requis sur le poste de l’utilisateur.

Après installation, ouvrir **Téléchargements → Plateformes compatibles** et cliquer sur **Vérifier les 1 031 plateformes**. Contrôler la mise à jour de l’heure, le nombre d’exemples et de lecteurs intégrés, puis vérifier que les trois catégories totalisent le nombre de services. Les incidents peuvent évoluer. L’option **Essais vidéo** utilise des publications publiques et affiche un résultat distinct. Vérifier également la sélection d’un MP4 direct et d’une vidéo avec piste audio en mode expert. Le [guide des plateformes](plateformes.md) détaille les résultats et leurs limites.

## Tester sans modifier la bibliothèque habituelle

Pour un lancement de développement, donner à `KAVA_TEST_DATA_DIR` un chemin absolu vers un dossier neuf. Le mode de débogage utilise ce dossier pour SQLite, les téléchargements par défaut et les outils installés à la volée. Ce réglage ne redirige pas le profil WebView2. Pour une isolation complète du navigateur et du stockage local, utiliser un profil de test séparé.

```powershell
$env:KAVA_TEST_DATA_DIR = Join-Path $PWD "target\test-kava\$([guid]::NewGuid())"
try {
    npm.cmd run tauri -- dev
} finally {
    Remove-Item Env:KAVA_TEST_DATA_DIR
}
```

Pour rejouer les contrôles natifs avec le profil WebView2, le catalogue et les fichiers de test séparés, utiliser les commandes suivantes. Le dossier temporaire de chaque essai est placé sous `target/windows-tests/`. Le programme de débogage lit le profil de test et vérifie le chemin des médias avant les opérations.

```powershell
npm.cmd run build
cargo build --locked --manifest-path src-tauri/Cargo.toml
npm.cmd run test:desktop
```

Le premier essai ouvre le schéma de la version 0.4.11 avec un titre, un favori, une playlist et un transfert en pause. Les autres scénarios utilisent des sons et des mires de test générés par FFmpeg, des serveurs locaux et WebView2. Le test des raccourcis réserve brièvement une combinaison libre, sans envoyer de touches. La transcription locale est facultative et se vérifie séparément avec `node scripts/windows-passages.mjs --install-tools`. Cette option télécharge le moteur et le modèle de test s’ils sont absents.

Contrôler le démarrage maximisé, les téléchargements audio et vidéo, la pause et la reprise, le mode expert, les playlists et les erreurs réseau. Tester aussi le retour dans une bibliothèque déjà parcourue, les coins et bords du mini-lecteur, le glisser de fenêtre, les boutons et la restauration de la taille. Réserver les essais de Corbeille et de conversion avec remplacement à des données jetables.

## Données et récupération

Le profil principal suit `ProjectDirs::from("com", "Kava", "Kava")`. Sous Windows, le chemin habituel est `%APPDATA%\Kava\Kava\data`. La base s’appelle `kava.db`. Les fichiers audio et vidéo sont dans les destinations choisies. La sauvegarde SQLite ne les contient pas.

- Avant la migration d’une bibliothèque de schéma 0 ou 1 vers le schéma 2, Kava crée `backups/kava-before-v2-*.db` avec [VACUUM INTO](https://www.sqlite.org/lang_vacuum.html). La version 0.4.11 utilisait le schéma 1. La copie est contrôlée par `PRAGMA quick_check` avant la transaction. Les changements de schéma et la reprise des destinations des transferts en attente sont validés ensemble. Si l’opération échoue, vérifier l’espace libre et les droits du dossier, puis relancer Kava.
- Une ancienne application peut refuser une base passée au schéma 2. En cas de retour à une version antérieure, conserver la base récente et utiliser le fichier correspondant à cette version. L’ancienne sauvegarde ignore les modifications effectuées depuis la mise à niveau. Les réglages du profil WebView2, dont certaines positions de lecture, restent distincts de cette copie SQLite.
- Pour restaurer une base, quitter entièrement Kava, conserver une copie du dossier de données actuel, puis tester une **copie** de la sauvegarde dans un profil isolé. Ne jamais combiner une base restaurée avec les journaux `-wal` ou `-shm` d’une autre base.
- Les images se trouvent dans `artwork`. Le dossier `bin/win-x64` contient les outils locaux historiques et les versions gérées dans `managed`. Un FFmpeg isolé y est écarté quand la version fournie possède la paire FFmpeg et FFprobe.
- La version Windows de diffusion écrit ses journaux dans `logs/daily` et limite la rotation à sept fichiers. Les journaux plus anciens déjà présents dans `logs` restent en place.

## Calendrier et outils

**Réglages → Système et diagnostics** permet de désactiver l’automatisation, de lancer un contrôle immédiat et de suivre ou d’annuler un transfert. Une désactivation enregistrée interrompt un transfert automatique et suspend aussi l’installation à la fermeture. Les commandes manuelles restent disponibles.

- Kava relit les dates à chaque ouverture. Un succès repousse le prochain contrôle de la source de sept jours. Un échec autorise une nouvelle tentative après une heure. En cas de coupure, le prochain contrôle peut retirer les seuls fichiers temporaires reconnus dans l’espace de préparation. Les dates futures sont ignorées en cas de correction de l’horloge. Une vérification manuelle qui découvre une mise à jour disponible laisse son installation automatique possible à la prochaine ouverture.
- Les sources sont indépendantes. Sous Windows x64, Kava consulte le [dépôt Kava](https://github.com/PierreTrehet/Kava/releases), [yt-dlp](https://github.com/yt-dlp/yt-dlp/releases), [GyanD](https://github.com/GyanD/codexffmpeg/releases) pour le couple FFmpeg/FFprobe et [shinchiro](https://github.com/shinchiro/mpv-winbuild-cmake/releases) pour mpv. Les composants npm et Rust sont intégrés à la compilation. Ils évoluent avec Kava.
- Les transferts automatiques des paquets se succèdent et visent un débit moyen de 6 Mio/s. Ce plafond descend à 768 Kio/s quand un téléchargement de média est actif. Les outils sont récupérés en HTTPS et comparés aux [empreintes publiées pour les fichiers GitHub](https://docs.github.com/en/rest/releases/assets). Pour yt-dlp, la liste SHA2-256SUMS est contrôlée. Ces empreintes dépendent de la confiance accordée aux dépôts amont.
- Chaque archive est traitée en lecture seule par le `tar.exe` du répertoire système Windows. Kava écrit les seuls fichiers attendus dans un dossier temporaire et vérifie leurs versions. L’activation des fichiers validés passe par `bin/win-x64/managed/maintenance-v1.json`. Les tâches en cours conservent les exécutables ouverts. Une paire FFmpeg/FFprobe incomplète est écartée. La génération précédente reste disponible.
- Si Windows refuse un binaire ou si le serveur change de convention de nommage, la version active reste en place. Vérifier l’erreur dans les réglages avant de relancer. L’absence de réponse réseau ne doit pas bloquer la lecture locale.

## Génération et distribution

Pour la dernière étape, `npm.cmd run build:windows-installer` appelle le script local de préparation des outils puis Tauri avec le verrouillage Cargo. Le résultat NSIS et MSI se trouve habituellement dans `src-tauri/target/release/bundle`. Depuis WSL, `scripts/build-windows-installer.sh` délègue la commande au poste Windows. Utiliser les dépendances npm de la plateforme qui exécute Vite.

### Préparer les versions signées

1. Utiliser la paire de clés de diffusion de l’éditeur, créée ou conservée hors du dépôt suivant le [guide de signature Tauri](https://v2.tauri.app/plugin/updater/). Configurer `KAVA_UPDATER_PUBLIC_KEY` avec **le contenu du fichier .pub**. Fournir la clé privée au processus Tauri par `TAURI_SIGNING_PRIVATE_KEY` et, le cas échéant, son mot de passe par `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Conserver la même clé publique dans les versions installées et les publications ultérieures.
2. Exécuter `npm.cmd run build:windows-signed` pour exiger la signature. Le script refuse une configuration incomplète et active `bundle.createUpdaterArtifacts`. Vérifier l’absence d’avertissement de discordance entre clé privée et clé publique. L’application compilée inclut la clé publique. La clé privée reste hors du paquet et du dépôt.
3. Tester une montée de version sur un profil Windows dédié. Pour une publication stable numérotée `X.Y.Z`, joindre `Kava_X.Y.Z_x64-setup.exe` et `Kava_X.Y.Z_x64-setup.exe.sig` à la même publication GitHub, sous le tag `vX.Y.Z`. Le serveur doit fournir l’empreinte SHA-256 de chaque fichier. Vérifier que la signature lie le nom et la version. Les préversions et les brouillons sont écartés par le canal stable.
4. Lors de la première adoption, installer explicitement une version contenant cette clé et le service de maintenance. Une ancienne installation dépourvue du service ne peut pas l’activer d’elle-même.

### Activation de Kava

L’activation silencieuse nécessite une installation NSIS par utilisateur dans le profil local, le mécanisme activé et une publication **plus récente**, stable et signée. Une signature Tauri est vérifiée en flux après téléchargement, puis de nouveau à la fermeture normale. Le [contrôle préalable NSIS](https://v2.tauri.app/reference/config/#installerhooks) attend la libération du fichier de session et abandonne si un autre exemplaire garde ce fichier ouvert. L’installateur ne reçoit aucune instruction de relance. La version suivante devient visible à la prochaine ouverture volontaire.

Sans signature admissible, en développement, en mode portable ou pour MSI, le parcours de téléchargement manuel reste disponible lorsque le nom, l’URL et l’empreinte de l’installateur sont valides. Il laisse le fichier dans Téléchargements, évite d’écraser un fichier existant et ouvre son dossier. Il n’exécute aucun installateur. Une signature Tauri ne remplace pas Authenticode.

### Recette Windows après compilation

- Lancer deux fois la même version, vérifier l’absence de seconde requête automatique avant échéance et la disponibilité du bouton manuel.
- Simuler une panne d’une seule source, une coupure réseau, un fichier corrompu, un antivirus qui refuse le nouveau fichier et une annulation. Vérifier les anciennes versions et l’intégrité de la bibliothèque.
- Laisser un téléchargement et une lecture actifs pendant un changement de version des outils. Confirmer que la nouvelle tâche voit les nouveaux chemins et que les précédentes finissent normalement.
- Exercer deux vraies versions stables signées dans un profil de recette. Vérifier le comportement à la fermeture de la dernière instance, le refus d’une signature invalide, le mode désactivé et le démarrage suivant. La préparation locale n’a pas exécuté cette installation.
