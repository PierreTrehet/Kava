(() => {
  'use strict';
  const secret = location.hash.slice(1);
  history.replaceState(null, '', '/');
  const el = (id) => document.getElementById(id);
  const copy = {
    fr: {
      pause: 'Pause',
      play: 'Reprendre',
      seek: 'Position de lecture',
      stop: 'Arrêter et revenir au PC',
      active: 'Garde cet onglet ouvert pour piloter la TV.',
      stopped: 'Diffusion arrêtée. La lecture reste en pause sur le PC.',
      finished: 'Lecture terminée. Tu peux fermer cet onglet.',
      error:
        'Lecture impossible. Vérifie le format du fichier et le réseau de la TV.',
      disconnected:
        'Connexion perdue. Vérifie la TV avant de reprendre sur le PC.',
      choose: 'Choisir le téléviseur',
      cancel: 'Annuler',
      connecting: 'Connexion…',
      ready:
        'Connecte le PC et la TV au même réseau privé. Garde cet onglet ouvert pendant la diffusion.',
      sdk: 'Google Cast est indisponible. Vérifie Chrome et ta connexion Internet.',
      gone: 'Accès indisponible. Relance la diffusion depuis Kava.',
      cancelled: 'Diffusion annulée. Tu peux fermer cet onglet.'
    },
    en: {
      pause: 'Pause',
      play: 'Resume',
      seek: 'Playback position',
      stop: 'Stop and return to PC',
      active: 'Keep this tab open to control your TV.',
      stopped: 'Casting stopped. Playback is paused on your PC.',
      finished: 'Playback finished. You can close this tab.',
      error:
        'Cannot play this file. Check its format and the TV’s network connection.',
      disconnected: 'Connection lost. Check your TV before resuming on the PC.',
      choose: 'Choose a TV',
      cancel: 'Cancel',
      connecting: 'Connecting…',
      ready:
        'Connect your PC and TV to the same private network. Keep this tab open while casting.',
      sdk: 'Google Cast is unavailable. Check Chrome and your internet connection.',
      gone: 'Access unavailable. Start casting again from Kava.',
      cancelled: 'Casting cancelled. You can close this tab.'
    },
    es: {
      pause: 'Pausar',
      play: 'Reanudar',
      seek: 'Posición de reproducción',
      stop: 'Detener y volver al PC',
      active: 'Mantén esta pestaña abierta para controlar la TV.',
      stopped: 'Transmisión detenida. La reproducción queda en pausa en el PC.',
      finished: 'Reproducción finalizada. Puedes cerrar esta pestaña.',
      error:
        'No se pudo reproducir. Comprueba el formato del archivo y la red de la TV.',
      disconnected:
        'Se perdió la conexión. Comprueba la TV antes de reanudar en el PC.',
      choose: 'Elegir el televisor',
      cancel: 'Cancelar',
      connecting: 'Conectando…',
      ready:
        'Conecta el PC y la TV a la misma red privada. Mantén esta pestaña abierta durante la transmisión.',
      sdk: 'Google Cast no está disponible. Comprueba Chrome y tu conexión a Internet.',
      gone: 'Acceso no disponible. Vuelve a transmitir desde Kava.',
      cancelled: 'Transmisión cancelada. Puedes cerrar esta pestaña.'
    },
    'pt-BR': {
      pause: 'Pausar',
      play: 'Retomar',
      seek: 'Posição de reprodução',
      stop: 'Parar e voltar ao PC',
      active: 'Mantenha esta guia aberta para controlar a TV.',
      stopped: 'Transmissão encerrada. A reprodução permanece pausada no PC.',
      finished: 'Reprodução concluída. Você pode fechar esta guia.',
      error:
        'Não foi possível reproduzir. Verifique o formato do arquivo e a rede da TV.',
      disconnected: 'Conexão perdida. Verifique a TV antes de retomar no PC.',
      choose: 'Escolher a TV',
      cancel: 'Cancelar',
      connecting: 'Conectando…',
      ready:
        'Conecte o PC e a TV à mesma rede privada. Mantenha esta guia aberta durante a transmissão.',
      sdk: 'Google Cast indisponível. Verifique o Chrome e sua conexão com a internet.',
      gone: 'Acesso indisponível. Inicie a transmissão novamente no Kava.',
      cancelled: 'Transmissão cancelada. Você pode fechar esta guia.'
    },
    de: {
      pause: 'Pause',
      play: 'Fortsetzen',
      seek: 'Wiedergabeposition',
      stop: 'Beenden und zurück zum PC',
      active: 'Lass diesen Tab zur Steuerung des Fernsehers geöffnet.',
      stopped:
        'Übertragung beendet. Die Wiedergabe auf dem PC bleibt pausiert.',
      finished: 'Wiedergabe beendet. Du kannst diesen Tab schließen.',
      error:
        'Wiedergabe nicht möglich. Prüfe Dateiformat und Netzwerkverbindung des Fernsehers.',
      disconnected:
        'Verbindung getrennt. Prüfe den Fernseher vor dem Fortsetzen am PC.',
      choose: 'Fernseher auswählen',
      cancel: 'Abbrechen',
      connecting: 'Verbindung wird hergestellt…',
      ready:
        'Verbinde PC und Fernseher mit demselben privaten Netzwerk. Lass diesen Tab während der Übertragung geöffnet.',
      sdk: 'Google Cast ist nicht verfügbar. Prüfe Chrome und deine Internetverbindung.',
      gone: 'Kein Zugriff. Starte die Übertragung erneut in Kava.',
      cancelled: 'Übertragung abgebrochen. Du kannst diesen Tab schließen.'
    },
    it: {
      pause: 'Pausa',
      play: 'Riprendi',
      seek: 'Posizione di riproduzione',
      stop: 'Interrompi e torna al PC',
      active: 'Tieni aperta questa scheda per controllare la TV.',
      stopped:
        'Trasmissione interrotta. La riproduzione sul PC rimane in pausa.',
      finished: 'Riproduzione terminata. Puoi chiudere questa scheda.',
      error:
        'Riproduzione impossibile. Controlla il formato del file e la rete della TV.',
      disconnected:
        'Connessione persa. Controlla la TV prima di riprendere sul PC.',
      choose: 'Scegli la TV',
      cancel: 'Annulla',
      connecting: 'Connessione…',
      ready:
        'Connetti il PC e la TV alla stessa rete privata. Tieni aperta questa scheda durante la trasmissione.',
      sdk: 'Google Cast non disponibile. Controlla Chrome e la connessione a Internet.',
      gone: 'Accesso non disponibile. Riavvia la trasmissione da Kava.',
      cancelled: 'Trasmissione annullata. Puoi chiudere questa scheda.'
    },
    id: {
      pause: 'Jeda',
      play: 'Lanjutkan',
      seek: 'Posisi pemutaran',
      stop: 'Hentikan dan kembali ke PC',
      active: 'Biarkan tab ini terbuka untuk mengontrol TV.',
      stopped: 'Transmisi berhenti. Pemutaran di PC tetap dijeda.',
      finished: 'Pemutaran selesai. Tab ini dapat ditutup.',
      error: 'Media tidak dapat diputar. Periksa format file dan jaringan TV.',
      disconnected: 'Koneksi terputus. Periksa TV sebelum melanjutkan di PC.',
      choose: 'Pilih TV',
      cancel: 'Batal',
      connecting: 'Menghubungkan…',
      ready:
        'Hubungkan PC dan TV ke jaringan pribadi yang sama. Biarkan tab ini terbuka selama transmisi.',
      sdk: 'Google Cast tidak tersedia. Periksa Chrome dan koneksi internet.',
      gone: 'Akses tidak tersedia. Mulai ulang transmisi dari Kava.',
      cancelled: 'Transmisi dibatalkan. Tab ini dapat ditutup.'
    },
    'zh-Hans': {
      pause: '暂停',
      play: '继续播放',
      seek: '播放位置',
      stop: '停止并返回电脑',
      active: '请保持此标签页打开，以控制电视。',
      stopped: '已停止投放。电脑上的播放仍处于暂停状态。',
      finished: '播放完毕。可以关闭此标签页。',
      error: '无法播放。请检查文件格式和电视的网络连接。',
      disconnected: '连接已断开。在电脑上继续播放前，请先检查电视。',
      choose: '选择电视',
      cancel: '取消',
      connecting: '正在连接…',
      ready: '请将电脑和电视连接到同一个专用网络。投放期间请保持此标签页打开。',
      sdk: 'Google Cast 不可用。请检查 Chrome 和互联网连接。',
      gone: '无法访问。请从 Kava 重新投放。',
      cancelled: '已取消投放。可以关闭此标签页。'
    },
    ar: {
      pause: 'إيقاف مؤقت',
      play: 'استئناف',
      seek: 'موضع التشغيل',
      stop: 'إيقاف البث والعودة إلى الكمبيوتر',
      active: 'اترك علامة التبويب هذه مفتوحة للتحكّم في التلفزيون.',
      stopped: 'توقّف البث. يظلّ التشغيل متوقفًا مؤقتًا على الكمبيوتر.',
      finished: 'انتهى التشغيل. يمكنك إغلاق علامة التبويب هذه.',
      error: 'تعذّر التشغيل. تحقّق من صيغة الملف وشبكة التلفزيون.',
      disconnected:
        'انقطع الاتصال. تحقّق من التلفزيون قبل الاستئناف على الكمبيوتر.',
      choose: 'اختيار التلفزيون',
      cancel: 'إلغاء',
      connecting: 'جارٍ الاتصال…',
      ready:
        'وصّل الكمبيوتر والتلفزيون بالشبكة الخاصة نفسها. اترك علامة التبويب هذه مفتوحة أثناء البث.',
      sdk: 'خدمة Google Cast غير متاحة. تحقّق من Chrome ومن اتصال الإنترنت.',
      gone: 'يتعذّر الوصول. أعِد بدء البث من Kava.',
      cancelled: 'أُلغي البث. يمكنك إغلاق علامة التبويب هذه.'
    },
    tr: {
      pause: 'Duraklat',
      play: 'Sürdür',
      seek: 'Oynatma konumu',
      stop: 'Durdur ve bilgisayara dön',
      active: 'TV’yi kontrol etmek için bu sekmeyi açık tut.',
      stopped: 'Yayın durduruldu. Bilgisayarda oynatma duraklatıldı.',
      finished: 'Oynatma bitti. Bu sekmeyi kapatabilirsin.',
      error:
        'Oynatılamadı. Dosya biçimini ve TV’nin ağ bağlantısını kontrol et.',
      disconnected:
        'Bağlantı kesildi. Bilgisayarda sürdürmeden önce TV’yi kontrol et.',
      choose: 'Televizyonu seç',
      cancel: 'İptal',
      connecting: 'Bağlanıyor…',
      ready:
        'Bilgisayarı ve TV’yi aynı özel ağa bağla. Yayın sırasında bu sekmeyi açık tut.',
      sdk: 'Google Cast kullanılamıyor. Chrome’u ve internet bağlantını kontrol et.',
      gone: 'Erişim sağlanamıyor. Yayını Kava’dan yeniden başlat.',
      cancelled: 'Yayın iptal edildi. Bu sekmeyi kapatabilirsin.'
    }
  };
  let text, context, owner, sdkTimer, progressTimer;
  let media, mediaUrl, start, position, duration;
  let paused = false,
    editing = false,
    seekingStart = false;
  let state = 'init';
  function language(locale) {
    const prefix = locale.split('-')[0];
    const lang =
      prefix === 'pt'
        ? 'pt-BR'
        : prefix === 'zh'
          ? 'zh-Hans'
          : Object.hasOwn(copy, prefix)
            ? prefix
            : 'fr';
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    text = copy[lang];
  }
  function status(message) {
    el('status').textContent = message;
  }

  async function control(body, keepalive = false) {
    const response = await fetch('/control', {
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-Kava-Cast': secret },
      body: JSON.stringify(body),
      keepalive,
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error('Kava');
    return response.json();
  }

  // Chrome may attach another session or the receiver may load a different
  // title. Never send a command to an unrelated application or media item.
  function ownsReceiver() {
    if (!owner || context.getCurrentSession() !== owner) return false;
    const current = owner.getMediaSession();
    if (!current) return true;
    return (
      current.media?.contentId === mediaUrl &&
      (!media || media.mediaSessionId === current.mediaSessionId)
    );
  }

  function finish(reason, message = text[reason], stopReceiver = true) {
    if (state === 'ended') return;
    state = 'ended';
    clearTimeout(sdkTimer);
    clearInterval(progressTimer);
    el('choose').hidden = el('cancel').hidden = el('controls').hidden = true;
    status(message);
    // Mark ended before calling the SDK. Its callbacks may run synchronously.
    try {
      media?.removeUpdateListener(update);
      if (stopReceiver && ownsReceiver()) owner.endSession(true);
    } catch {
      if (reason !== 'stopped' && reason !== 'cancelled')
        status(text.disconnected);
    }
    if (reason === 'finished' && duration) position = duration;
    void control({ action: 'end', reason, position }, true).catch(() => {});
  }

  function clock(seconds) {
    const n = Math.floor(seconds);
    const pad = (part) => String(part).padStart(2, '0');
    const minutes = Math.floor(n / 60);
    const hours = Math.floor(minutes / 60);
    return (
      (hours ? hours + ':' + pad(minutes % 60) : minutes) + ':' + pad(n % 60)
    );
  }

  function preview(value) {
    el('position').textContent = clock(value);
    el('seek').setAttribute('aria-valuetext', clock(value));
  }

  function update(alive = true) {
    if (state !== 'playing') return;
    if (!ownsReceiver())
      return finish('disconnected', text.disconnected, false);
    switch (media.idleReason) {
      case 'FINISHED':
        return finish('finished');
      case 'ERROR':
        return finish('error');
      case 'CANCELLED':
        return finish('stopped');
      case 'INTERRUPTED':
        return finish('disconnected', text.disconnected, false);
    }
    if (!alive) return finish('disconnected', text.disconnected, false);
    const settled =
      media.playerState === 'PLAYING' || media.playerState === 'PAUSED';
    if (settled) {
      paused = media.playerState === 'PAUSED';
    }
    const length = media.media?.duration;
    if (Number.isFinite(length) && length > 0) duration = length;
    // A receiver starting at an offset can report zero while buffering.
    // Preserve that offset until playback is observed or the user seeks.
    const now = media.getEstimatedTime();
    const atStart =
      now === 0 &&
      (seekingStart || (settled && (position !== undefined || start === 0)));
    if (Number.isFinite(now) && (now > 0 || atStart)) {
      position = duration ? Math.min(now, duration) : now;
      if (now === 0) seekingStart = false;
    }
    const seek = el('seek');
    if (!editing) {
      seek.disabled = !duration;
      if (duration) seek.max = String(duration);
      seek.value = String(position ?? start);
      preview(position ?? start);
    }
    el('duration').textContent = duration ? clock(duration) : '–:––';
    el('toggle').querySelector('span').textContent = paused
      ? text.play
      : text.pause;
    el('play').toggleAttribute('hidden', !paused);
    el('pause').toggleAttribute('hidden', paused);
  }

  async function watchPicker() {
    // Closing the PC dialog before LOAD also retires the chooser. This
    // observer never starts a session and cannot renew the invitation.
    while (state !== 'ended' && state !== 'playing') {
      try {
        const reply = await control({ action: 'watch' });
        if (state === 'playing' || state === 'ended') return;
        if (reply.reason === 'stopped' || reply.reason === 'cancelled')
          return finish(start === undefined ? 'cancelled' : 'stopped');
        if (reply.reason !== null) return finish('error', text.gone);
      } catch {
        if (state !== 'playing' && state !== 'ended')
          finish('error', text.gone);
        return;
      }
    }
  }

  async function poll() {
    // Rust holds each request until the next progress tick or a stop. A
    // chained JS timer could be throttled for a minute in a background tab.
    while (state === 'playing') {
      update();
      if (state !== 'playing') return;
      try {
        const reply = await control({
          action: 'progress',
          position: position ?? start,
          paused
        });
        if (reply.stop === true) {
          // A remote stop or a different media session can win this race.
          update();
          return finish('stopped');
        }
        if (reply.stop !== false) throw new Error('Control');
      } catch {
        return finish('disconnected', text.gone);
      }
    }
  }

  function command(method, request = null) {
    if (state !== 'playing') return;
    if (!ownsReceiver())
      return finish('disconnected', text.disconnected, false);
    const button = el('toggle');
    button.disabled = true;
    const done = () => {
      if (state !== 'playing') return;
      button.disabled = false;
      if (method === 'seek') editing = false;
      update();
    };
    try {
      media[method](request, done, () => finish('error'));
    } catch {
      finish('error');
    }
  }

  // Only the one private, opaque URL issued by Kava may enter a Cast LOAD.
  function localClip(clip) {
    const url = new URL(clip.url);
    const [first, second] = url.hostname.split('.').map(Number);
    return (
      url.protocol === 'http:' &&
      url.port &&
      url.origin + url.pathname === clip.url &&
      (url.hostname === '127.0.0.1' ||
        first === 10 ||
        (first === 192 && second === 168) ||
        (first === 172 && second >= 16 && second <= 31)) &&
      /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) &&
      /^\/[a-f0-9]{64}$/.test(url.pathname) &&
      url.pathname.slice(1) !== secret &&
      /^(audio|video)\/[a-z0-9.+-]+$/.test(clip.mime) &&
      Number.isFinite(clip.position) &&
      clip.position >= 0
    );
  }

  async function load() {
    state = 'loading';
    const device = owner.getCastDevice();
    let name = device.friendlyName;
    try {
      name = decodeURIComponent(name);
    } catch {
      /* A literal percent sign. */
    }
    el('device').textContent = name;
    el('device').hidden = false;
    let clip;
    try {
      clip = await control({ action: 'load' });
    } catch {
      return finish('error', text.gone);
    }
    if (state !== 'loading') return;
    if (context.getCurrentSession() !== owner) return finish('disconnected');
    if (!localClip(clip)) return finish('error', text.gone);
    start = clip.position;
    mediaUrl = clip.url;
    const info = new chrome.cast.media.MediaInfo(mediaUrl, clip.mime);
    info.metadata = new chrome.cast.media.GenericMediaMetadata();
    info.metadata.title = document.querySelector('h1').textContent;
    const request = new chrome.cast.media.LoadRequest(info);
    request.currentTime = start;
    request.autoplay = true;
    await owner.loadMedia(request);
    if (state !== 'loading') return;
    media = owner.getMediaSession();
    if (!media || !ownsReceiver()) return finish('error');
    state = 'playing';
    media.addUpdateListener(update);
    el('cancel').hidden = true;
    el('controls').hidden = false;
    status(text.active);
    progressTimer = setInterval(update, 500);
    el('toggle').focus();
    await poll();
  }

  function ready() {
    state = 'ready';
    status(text.ready);
    el('choose').hidden = false;
    el('cancel').hidden = false;
  }

  async function choose() {
    if (state !== 'ready') return;
    state = 'choosing';
    el('choose').hidden = true;
    status(text.connecting);
    try {
      // Calling this synchronously in the click handler preserves user activation.
      await context.requestSession();
      owner = context.getCurrentSession();
      if (state === 'ended') {
        if (ownsReceiver()) owner.endSession(true);
        return;
      }
      if (!owner) return finish('error');
      await load();
    } catch (error) {
      if (state === 'ended') return;
      if (
        state === 'choosing' &&
        (error === 'cancel' ||
          error?.code === 'cancel' ||
          error?.name === 'AbortError')
      ) {
        ready();
        el('choose').focus();
      } else finish('error', state === 'choosing' ? text.sdk : text.error);
    }
  }

  function startSdk() {
    state = 'sdk';
    const fail = () => {
      if (state === 'sdk') finish('error', text.sdk);
    };
    // The Google loader captures this callback when its script first executes.
    window.__onGCastApiAvailable = (available) => {
      if (state !== 'sdk') return;
      clearTimeout(sdkTimer);
      if (!available) return fail();
      try {
        context = cast.framework.CastContext.getInstance();
        context.setOptions({
          receiverApplicationId:
            chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
          autoJoinPolicy: chrome.cast.AutoJoinPolicy.PAGE_SCOPED,
          resumeSavedSession: false,
          language: document.documentElement.lang
        });
        context.addEventListener(
          cast.framework.CastContextEventType.SESSION_STATE_CHANGED,
          (event) => {
            if (
              owner &&
              event.session === owner &&
              event.sessionState === 'SESSION_ENDED'
            )
              finish('disconnected', text.disconnected, false);
          }
        );
        ready();
      } catch {
        fail();
      }
    };
    sdkTimer = setTimeout(fail, 15000);
    const script = document.createElement('script');
    script.src =
      'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
    script.onerror = fail;
    document.head.append(script);
  }

  document.addEventListener('DOMContentLoaded', async () => {
    language(navigator.language);
    status(text.connecting);
    try {
      if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('Invitation');
      const info = await control({ action: 'init' });
      language(info.language);
      document.querySelector('h1').textContent = info.title;
      el('video').toggleAttribute('hidden', info.kind === 'audio');
      el('audio').toggleAttribute('hidden', info.kind !== 'audio');
      el('item').hidden = false;
      el('choose').querySelector('span').textContent = text.choose;
      el('cancel').textContent = text.cancel;
      el('choose').addEventListener('click', choose);
      el('cancel').addEventListener('click', () => finish('cancelled'));
      el('stop').querySelector('span').textContent = text.stop;
      el('stop').addEventListener('click', () => finish('stopped'));
      el('toggle').addEventListener('click', () =>
        command(paused ? 'play' : 'pause')
      );
      const seek = el('seek');
      seek.setAttribute('aria-label', text.seek);
      seek.addEventListener('input', () => {
        editing = true;
        preview(seek.valueAsNumber);
      });
      seek.addEventListener('change', () => {
        const request = new chrome.cast.media.SeekRequest();
        request.currentTime = seek.valueAsNumber;
        seekingStart = request.currentTime === 0;
        command('seek', request);
      });
      window.addEventListener('pagehide', () => {
        finish(owner ? 'stopped' : 'cancelled');
      });
      status(text.connecting);
      startSdk();
      void watchPicker();
    } catch {
      status(text.gone);
    }
  });
})();
