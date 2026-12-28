# Essais locaux du lecteur Android

Employer un émulateur jetable et une application debug. Les commandes supposent que la variable `ANDROID_SERIAL` désigne cet émulateur et que les deux APK debug de la même révision sont installés. Vérifier son nom avant toute écriture. La procédure générale se trouve dans le [guide Android](../../docs/android.md).

## Lecture et copies hors connexion

Depuis la racine du dépôt, lancer `node android/qa/playback-fixture.mjs` dans un terminal. Le script génère une mire de dix secondes avec une piste AAC silencieuse, puis ses variantes HLS et DASH et une édition de huit secondes pour les essais de changement de source. Il utilise FFmpeg pour Windows fourni par le projet, ou l’exécutable indiqué dans `KAVA_FFMPEG`. Il sert uniquement ces fichiers temporaires sur l’adresse de boucle locale. L’option `--check` vérifie une lecture partielle, arrête le serveur et efface les fichiers temporaires.

Dans un deuxième terminal PowerShell, remplacer le numéro de port et le chemin par les valeurs affichées.

```powershell
$serial = $env:ANDROID_SERIAL
if (-not $serial -or $serial -notmatch '^emulator-\d+$') { throw "Émulateur de test requis" }
adb -s $serial emu avd name
$port = 12345
$video = '<chemin fourni pour video.mp4>'
$tests = 'com.kava.mobile.debug.test/androidx.test.runner.AndroidJUnitRunner'
$folder = '/sdcard/Android/data/com.kava.mobile.debug/files'
adb -s $serial shell mkdir -p $folder
adb -s $serial push $video "$folder/window-fixture.mp4"
adb -s $serial reverse --no-rebind "tcp:$port" "tcp:$port"
if ($LASTEXITCODE) { throw "Port non redirigé" }
try {
    adb -s $serial shell am instrument -w -e kavaAdaptiveHost "http://127.0.0.1:$port" -e kavaWindow yes -e kavaPlayback yes -e kavaLevels yes $tests
} finally {
    adb -s $serial reverse --remove "tcp:$port"
}
```

Arrêter le premier terminal avec Ctrl+C. Tous les liens de test utilisent l’hôte local. Les fiches de la bibliothèque prennent une identité fictive sous `example.org`, jamais contactée. Le test injecte le plan résolu depuis la mire locale. Il vérifie le décodage d’images et d’échantillons audio, le saut, la publication MediaStore, la reprise locale et le retrait de la copie. Le son est coupé sur le décodeur d’essai. Les deux références de niveau mesurées par FFmpeg restent en pause.

## File mixte et gestes

Le scénario suivant crée trois fiches et une playlist persistantes dans le profil de test. Réserve-le à un émulateur jetable, distinct d’une bibliothèque personnelle ou d’une recette qui exige une base vide. Installe les deux APK de débogage, confirme le nom de cet émulateur et copie la mire `window-fixture.mp4` comme ci-dessus.

```powershell
$serial = $env:ANDROID_SERIAL
if (-not $serial -or $serial -notmatch '^emulator-\d+$') { throw "Émulateur de test requis" }
$nom = '<nom exact du profil de test créé pour cette recette>'
if ((adb -s $serial emu avd name | Select-Object -First 1) -ne $nom) { throw "Profil différent" }
$tests = 'com.kava.mobile.debug.test/androidx.test.runner.AndroidJUnitRunner'
adb -s $serial shell run-as com.kava.mobile.debug mkdir -p files
adb -s $serial shell run-as com.kava.mobile.debug touch files/.kava-mobile-synthetic
adb -s $serial shell am instrument -w -e class com.kava.mobile.MixedQueueDeviceTest -e kavaMixedQueue yes $tests
adb -s $serial shell am instrument -w -e class com.kava.mobile.PlayerGestureTest -e kavaGestures yes $tests
```

La file audio, vidéo, audio est déplacée en pause, restaurée depuis sa sauvegarde puis vidée. La position tolère un écart de 30 ms. Une fois le lecteur vidé, « Repartir du début » et « Marquer terminé » remettent à zéro la position enregistrée dans la dernière session, uniquement si elle concerne ce titre. La file et le mode de lecture restent intacts. Un autre essai remplace un enregistrement de 24 secondes par un fichier de 36 secondes, conserve le titre et sa position dans le lecteur et vérifie la nouvelle durée. Les actions d’accessibilité testent le réordonnancement, le verrouillage, la rotation et les gestes activés puis désactivés. L’essai `-e kavaPlayback yes -e kavaStorage yes` vérifie sur ce même profil que le nettoyage laisse intacts l’original et un transfert interrompu.

Le test `node --test scripts/windows-transcript.test.mjs` compare l’asset VTT livré dans l’APK de test à l’export réel du lecteur Windows. L’essai Android `PlaybackDeviceTest` relit cet asset et vérifie temps, langue, caractères spéciaux et recherche après indexation.

## Publication modifiée et original importé

Sur le même profil jetable, `EngineDeviceTest#movedEpisodeCannotReplaceTheRequestedOneAtItsOldIndex` démarre un podcast avec deux enregistrements sur l’adresse de boucle locale. Les signaux audio sont identiques. Seul l’identifiant permet de distinguer les épisodes. Kava doit refuser l’analyse et le téléchargement de B à une position maintenant occupée par A. Les deux opérations doivent réussir à la nouvelle position de B. `MixedQueueDeviceTest` vérifie également que réparer un lien après cet échec conserve le titre choisi, la pochette, la position, le favori et la playlist, puis retire uniquement le fragment obsolète.

Le test `Html5DeviceTest` utilise le même MP4 silencieux et le même marqueur de profil que l’essai de file mixte. Il propose deux lecteurs sur une page locale, change leurs adresses temporaires et inverse leur ordre en gardant les mêmes numéros. Le second MP4 porte un bloc `free` pour rendre les octets distincts. Les contrôles portent sur l’URL utilisée en mémoire, l’égalité exacte de la copie, les requêtes émises et le refus des sélections ambiguës, périmées ou disparues. Une réponse HTTP 403 du serveur de fichiers ne doit provoquer aucune réouverture automatique de la page.

```powershell
if ((adb -s $serial emu avd name | Select-Object -First 1) -ne $nom) { throw "Profil différent" }
adb -s $serial shell am instrument -w -e class com.kava.mobile.Html5DeviceTest -e kavaMixedQueue yes $tests
```

Les [cas de normalisation communs](../../shared/kava-html5.fixture.json) contiennent des adresses fictives. `Html5SelectionTest` vérifie les mêmes identifiants que Windows, y compris plusieurs formats et un manifeste, puis une permutation au-delà de la page d’aperçu. `HybridLibraryTest` contrôle l’ordre manuel après réparation, les références de sauvegarde, le refus des pages temporaires et le retour ultérieur de la source remplacée.

Pour vérifier les fichiers, autorise uniquement les deux dossiers synthétiques `Music/Kava` et `Movies/Kava` avec **Retrouver mes médias**. Dans le répertoire privé `cache/` de l’application debug, prépare une mire vidéo MP4 et un enregistrement MP3 de test, entre 1 000 et 5 000 000 octets chacun, nommés `recovery-fixture.mp4` et `recovery-fixture.mp3`. Exécute ensuite les commandes suivantes en conservant les variables et le contrôle de profil de la section précédente.

```powershell
if ((adb -s $serial emu avd name | Select-Object -First 1) -ne $nom) { throw "Profil différent" }
adb -s $serial shell am instrument -w -e class 'com.kava.mobile.EngineDeviceTest#movedEpisodeCannotReplaceTheRequestedOneAtItsOldIndex' $tests
adb -s $serial shell am instrument -w -e class 'com.kava.mobile.LibraryDeviceTest#restoringBothFoldersKeepsEachPhysicalDownloadOnlyOnce' -e kavaRecovery yes $tests
```

Le second essai publie deux fichiers synthétiques, retire leurs références de la base de test puis les retrouve par le sélecteur de dossiers. Il contrôle le dédoublonnage, l’empreinte et les liens de playlist avant et après déplacement. Une fiche reliée à un original importé doit refuser le retrait de copie, même si un lien est enregistré. Les deux commandes doivent afficher `OK (1 test)`.

## Contrôles séparés

- `-e kavaScale yes` active `LibraryScaleDeviceTest`. Les sorties `KAVA_SCALE` donnent les temps en microsecondes pour 5 000 et 25 000 fiches. Un premier passage précède trois répétitions dont la médiane est affichée. Les données sont générées en mémoire. Le test couvre le filtrage, le tri A–Z, la sélection, la recherche de playlist, le retour au titre et le décodeur Media3. Il ne mesure pas la fréquence d’affichage.
- `-e kavaPortable yes` active `PortableDeviceTest`. Placer dans les fichiers externes du paquet debug le fichier `portable-windows.zip` de l’essai croisé, deux playlists Portable A et Portable B partageant un seul WAV de trois secondes intitulé Silence. Le test Android exporte son propre fichier `portable-android.zip` dans ce même répertoire.
- `-e kavaPortableParts yes` active `PortableDeviceTest#volumesWindowsRoundTrip`. Le test refuse le dernier volume altéré avant toute écriture, importe deux fois les mêmes listes puis prépare les volumes Android pour leur relecture sur le PC. La procédure ci-dessous prépare les données.
- `AccessibleControlsTest` vérifie dans l’arbre d’accessibilité Android les noms, états, actions et champs désactivés de trois interrupteurs. `QueueHandoffDeviceTest` vérifie avec une session Media3 locale l’ordre des prochains titres en lecture aléatoire. Lancer ces deux tests avec `adb -s $serial shell am instrument -w -e class 'com.kava.mobile.AccessibleControlsTest,com.kava.mobile.QueueHandoffDeviceTest' $tests` et vérifier `OK (2 tests)`.
- Pour tester le QR de l’APK signé et les transferts via le panneau Chromium, consulter [les essais entre appareils](../../docs/appareils.md). Pour les commandes à distance sans téléviseur, consulter [le guide Cast](../../docs/cast.md).
- `CarLibraryDeviceTest` contrôle les deux connexions au service Kava, celle de Media3 et celle du navigateur multimédia système. La seconde commence avec l’identité provisoire du service. L’accès au catalogue dépend ensuite de l’identité réelle du demandeur.
- Les mesures `KAVA_AUDIO` comprennent l’écart de niveau calculé à partir du signal et du gain Media3, le nombre de remises en mémoire tampon à la jonction, la mémoire proportionnelle du processus et le compteur de charge. La batterie émulée ne donne aucune estimation de l’autonomie d’un téléphone.

### Contrôle des archives fractionnées

Le test utilise des volumes de 521 octets pour exercer les coupures au milieu d’une entrée ZIP sans nécessiter plusieurs gigaoctets. Utiliser PowerShell 7.4 ou plus récent pour le transfert binaire, depuis la racine du dépôt avec Rust, les outils Windows de Kava et un émulateur de test neuf. Les deux APK de débogage doivent être installés. Les fichiers restent dans le profil jetable et le répertoire de vérification local.

```powershell
$serial = $env:ANDROID_SERIAL
if ($serial -notmatch '^emulator-\d+$' -or (adb -s $serial shell getprop ro.kernel.qemu) -ne '1') { throw 'Émulateur dédié requis' }
adb -s $serial emu avd name
$pkg = 'com.kava.mobile.debug'
$tests = 'com.kava.mobile.debug.test/androidx.test.runner.AndroidJUnitRunner'
$case = 'com.kava.mobile.PortableDeviceTest#volumesWindowsRoundTrip'
$root = Join-Path $PWD ('target/parts-qa-' + [guid]::NewGuid().ToString('N'))
git check-ignore -q -- $root
if ($LASTEXITCODE) { throw 'Sortie de test non ignorée' }
$null = New-Item -ItemType Directory -Path $root
$env:KAVA_PORTABLE_TEST_EXPORT = Join-Path $root 'portable-windows-parts'
$env:KAVA_PORTABLE_TEST_IMPORT = Join-Path $root 'portable-android-parts'
$env:KAVA_PORTABLE_TEST_FFPROBE = (Resolve-Path 'src-tauri/resources/bin/win-x64/ffprobe.exe').Path
cargo test --locked --manifest-path src-tauri/Cargo.toml write_android_sample -- --ignored
if ($LASTEXITCODE) { throw 'Export Windows en échec' }
adb -s $serial shell run-as $pkg mkdir -p files
adb -s $serial shell run-as $pkg test -e files/portable-windows-parts
if (!$LASTEXITCODE) { throw 'Utiliser un profil neuf' }
tar.exe -cf - -C $root portable-windows-parts | adb -s $serial shell -T run-as $pkg tar -xf - -C files
if ($LASTEXITCODE) { throw 'Copie interrompue' }
$result = adb -s $serial shell am instrument -w -e class $case -e kavaPortableParts yes $tests
if (($result -join ' ') -notmatch 'OK \(1 test\)') { throw ($result -join ' ') }
adb -s $serial pull "/sdcard/Android/data/$pkg/files/portable-android-parts" $env:KAVA_PORTABLE_TEST_IMPORT
if ($LASTEXITCODE) { throw "Lecture de l’export Android en échec" }
cargo test --locked --manifest-path src-tauri/Cargo.toml android_sample -- --ignored --skip write_android_sample
```

L’essai Rust facultatif `real_zip64_preview_and_one_gib_volumes` utilise de vrais volumes de 1 Gio. Définir `KAVA_PORTABLE_LARGE_DIR` avec un répertoire temporaire local acceptant les fichiers creux et disposant de plus de 10 Gio libres.

## Catalogue automobile

L’APK Android habituel déclare Android Auto pour la projection depuis un téléphone. Le banc ci-dessous utilise un [émulateur Android Automotive OS](https://developer.android.com/training/cars/testing/emulator). Il teste le même service et la même médiathèque dans le lecteur système du véhicule. Le [manifeste de test](automotive/AndroidManifest.xml) remplace la déclaration de projection par celle du [lecteur embarqué](https://developer.android.com/training/cars/media/automotive-os) et retire le lanceur du téléphone. Ce manifeste et les données de test restent hors de l’APK de diffusion.

Utiliser un profil neuf nommé `KavaAutoQA50`, avec l’image Android Automotive API 35 extension 15 x86-64 et le lecteur `com.android.car.media`. Terminer l’initialisation du profil conducteur. Sélectionner le numéro de série de cet émulateur et l’indiquer dans `ANDROID_SERIAL`. Sous PowerShell 7 depuis la racine, avec `ANDROID_HOME` configuré :

```powershell
$serial = $env:ANDROID_SERIAL
$avdName = 'KavaAutoQA50'
if ($serial -notmatch '^emulator-\d+$' -or (adb -s $serial emu avd name | Select-Object -First 1) -cne $avdName) { throw 'Émulateur inattendu' }
.\android\gradlew.bat -p android -I qa/automotive.gradle -PkavaAbis=x86_64 :app:assembleDebug :app:assembleDebugAndroidTest
if ($LASTEXITCODE) { throw 'Compilation interrompue' }
$apk = 'target/qa-automotive/build/outputs/apk'
$driver = (adb -s $serial shell am get-current-user).Trim()
adb -s $serial install --user $driver -r -g "$apk/debug/app-debug.apk"
adb -s $serial install --user $driver -r -g "$apk/androidTest/debug/app-debug-androidTest.apk"
.\android\qa\automotive.ps1 -Serial $serial -AvdName $avdName
```

Le [script](automotive.ps1) laisse les données synthétiques dans le profil jetable. Il crée deux WAV silencieux, une référence vidéo et un lien, puis ouvre le [lecteur système](https://developer.android.com/reference/android/car/media/CarMediaIntents). Il vérifie les onglets, l’ordre et l’absence de vidéo ou de lien. La reprise part à 42 secondes. Le script teste ensuite la pause, le redémarrage depuis la playlist et les commandes Suivant et Précédent. Pour éprouver la projection Android Auto, utiliser séparément [l’unité de bord de développement](https://developer.android.com/training/cars/testing/dhu) avec un téléphone configuré ou un véhicule compatible à l’arrêt.
