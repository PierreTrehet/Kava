// The sender runs in an isolated Chromium. Its only Cast implementation
// is a local test double served in place of Google's SDK.
import { chromium } from 'playwright';

export const sdk =
  'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';

export function castBrowser() {
  return chromium.launch({
    headless: true,
    channel: 'chromium',
    args: [
      '--mute-audio',
      '--disable-background-networking',
      '--disable-features=MediaRouter,DialMediaRouteProvider,CastMediaRouteProvider',
      '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1'
    ]
  });
}

export function fakeSdk(options = {}) {
  return {
    contentType: 'application/javascript',
    body: '(' + simulate.toString() + ')(' + JSON.stringify(options) + ')'
  };
}

function simulate(options) {
  const log = (window.castLog = {
    requests: 0,
    loads: [],
    gestures: [],
    stops: 0
  });
  const events = new EventTarget();
  const notify = (type, sessionState) =>
    events.dispatchEvent(
      Object.assign(new Event(type), { session: current, sessionState })
    );
  let current = null;
  const context = {
    setOptions(value) {
      log.options = value;
    },
    getCastState: () => (current ? 'CONNECTED' : 'NOT_CONNECTED'),
    getCurrentSession: () => current,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    async requestSession() {
      log.gestures.push(navigator.userActivation.isActive);
      log.requests++;
      if (log.requests <= options.cancel) throw 'cancel';
      current = session;
      notify('sessionstatechanged', 'SESSION_RESUMED');
      return null;
    }
  };
  const updates = new Set();
  const send = (alive) => updates.forEach((callback) => callback(alive));
  const media = {
    mediaSessionId: 4,
    playerState: 'PLAYING',
    idleReason: null,
    getEstimatedTime() {
      return this.currentTime;
    },
    addUpdateListener(fn) {
      updates.add(fn);
    },
    removeUpdateListener(fn) {
      updates.delete(fn);
    },
    pause(_, ok) {
      this.playerState = 'PAUSED';
      send(true);
      ok();
    },
    play(_, ok) {
      this.playerState = 'PLAYING';
      send(true);
      ok();
    },
    seek(req, ok) {
      this.currentTime = req.currentTime;
      send(true);
      ok();
    }
  };
  let playing;
  const session = {
    getCastDevice: () => ({ friendlyName: 'BRAVIA%20%26%20Salon' }),
    getMediaSession: () => playing,
    async loadMedia(req) {
      log.loads.push(req);
      if (options.unplayable) throw 'load_media_failed';
      if (options.waitForLoad)
        await new Promise((resolve) => (window.releaseLoad = resolve));
      media.media = { ...req.media, duration: options.duration ?? 330 };
      media.currentTime = options.buffering ? 0 : req.currentTime;
      if (options.buffering) media.playerState = 'BUFFERING';
      playing = media;
    },
    endSession(stop) {
      if (stop) log.stops++;
      notify('sessionstatechanged', 'SESSION_ENDED');
      current = null;
    }
  };
  window.receiver = {
    finish(reason) {
      media.playerState = 'IDLE';
      media.idleReason = reason;
      media.currentTime = 0;
      playing = null;
      send(false);
    },
    disconnect() {
      notify('sessionstatechanged', 'SESSION_ENDED');
      current = null;
    },
    disappear() {
      current = null;
    },
    restartAndPause() {
      media.currentTime = 0;
      media.playerState = 'PAUSED';
      send(true);
    },
    replace() {
      playing = { mediaSessionId: 7, media: { contentId: 'other' } };
      send(false);
    }
  };
  window.chrome.cast = {
    media: {
      DEFAULT_MEDIA_RECEIVER_APP_ID: 'CC1AD845',
      MediaInfo: class {
        constructor(contentId, contentType) {
          Object.assign(this, { contentId, contentType });
        }
      },
      GenericMediaMetadata: class {},
      LoadRequest: class {
        constructor(media) {
          this.media = media;
        }
      },
      SeekRequest: class {},
      PlayerState: {
        IDLE: 'IDLE',
        PLAYING: 'PLAYING',
        PAUSED: 'PAUSED',
        BUFFERING: 'BUFFERING'
      },
      IdleReason: {
        FINISHED: 'FINISHED',
        INTERRUPTED: 'INTERRUPTED',
        CANCELLED: 'CANCELLED',
        ERROR: 'ERROR'
      }
    },
    AutoJoinPolicy: { PAGE_SCOPED: 'page_scoped' },
    ErrorCode: { CANCEL: 'cancel' }
  };
  window.cast = {
    framework: {
      CastContext: { getInstance: () => context },
      CastContextEventType: {
        SESSION_STATE_CHANGED: 'sessionstatechanged',
        CAST_STATE_CHANGED: 'caststatechanged'
      },
      SessionState: {
        SESSION_STARTED: 'SESSION_STARTED',
        SESSION_RESUMED: 'SESSION_RESUMED',
        SESSION_ENDED: 'SESSION_ENDED'
      },
      CastState: { NO_DEVICES_AVAILABLE: 'NO_DEVICES_AVAILABLE' }
    }
  };
  window.__onGCastApiAvailable(!options.offline);
}
