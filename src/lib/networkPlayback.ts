import { i18n } from '@/lib/i18n';
import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import type { LibraryEntry } from '@/store/libraryStore';
import { activeCard } from '@/store/streamPreview';
import type shaka from 'shaka-player';
import { create } from 'zustand';

type Session = {
  id: string;
  kind: 'direct' | 'hls' | 'dash';
  live: boolean;
  mime: string;
  master: string;
  bytes?: number;
};
type NetworkTracks = {
  item: string;
  owner: string;
  live: boolean;
  label: string;
  selected: number;
  choices: { id: number; label: string }[];
  select: (id: number) => void;
};
// The bottom bar and the open reader control the same decoder. Only its
// owner may update or release these controls, even if opens finish out of order.
const networkState = create<{ tracks?: NetworkTracks }>(() => ({}));
export const useNetworkTracks = (id?: string) =>
  networkState((s) => (s.tracks?.item === id ? s.tracks : undefined));

export function retainNetworkTracks(previous: string, id: string) {
  const tracks = networkState.getState().tracks;
  if (tracks?.item === previous)
    networkState.setState({ tracks: { ...tracks, item: id } });
}

export function previewOf(entry: LibraryEntry) {
  return {
    url: entry.webpageUrl,
    kind: entry.kind,
    part: entry.part,
    videoId: entry.videoId === entry.id ? undefined : entry.videoId,
    title: entry.title,
    uploader: entry.uploader,
    durationSec: entry.durationSec,
    artworkPath: entry.artworkPath
  };
}
export const networkLabel = (session: Pick<Session, 'kind' | 'live'>) =>
  (session.live ? i18n.t('listening.live') + ' · ' : '') +
  (session.kind === 'direct'
    ? i18n.t('listening.online')
    : session.kind.toUpperCase());

let initialized = false;
const requests = new WeakMap<shaka.extern.Request, string>();
async function adaptivePlayer() {
  const { default: library } = await import('shaka-player');
  if (!initialized) {
    initialized = true;
    library.polyfill.installAll();
    // The library parses manifests locally. Every request, including nested
    // absolute URLs, must go through the same restricted native session.
    // Shaka selects the scheme before awaiting its request filters. Register
    // both schemes at application priority and attach the per-player handle
    // out of band. No URI rewriting, network headers or fallback fetch.
    const broker: shaka.extern.SchemePlugin = (
      route,
      request,
      type,
      progress,
      headersReceived
    ) => {
      const id = requests.get(request);
      const started = performance.now();
      let canceled = false;
      const fetchBytes = async (): Promise<shaka.extern.Response> => {
        const manifest =
          type === library.net.NetworkingEngine.RequestType.MANIFEST;
        if (
          !id ||
          !route ||
          (!manifest &&
            type !== library.net.NetworkingEngine.RequestType.SEGMENT)
        ) {
          throw new Error(i18n.t('listening.unsupported'));
        }
        const range = request.headers.Range ?? request.headers.range;
        const data = await invoke<ArrayBuffer>('online_segment', {
          id,
          route,
          range,
          manifest
        });
        if (canceled)
          throw new DOMException(i18n.t('listening.closed'), 'AbortError');
        const timeMs = Math.max(1, performance.now() - started);
        progress(timeMs, data.byteLength, 0);
        const headers: Record<string, string> = {
          'content-length': String(data.byteLength)
        };
        if (manifest)
          headers['content-type'] = new TextDecoder()
            .decode(data.slice(0, 64))
            .trim()
            .startsWith('#EXTM3U')
            ? 'application/vnd.apple.mpegurl'
            : 'application/dash+xml';
        headersReceived(headers);
        return {
          uri: route,
          originalUri: route,
          originalRequest: request,
          data,
          status: range ? 206 : 200,
          headers,
          timeMs
        };
      };
      return new library.util.AbortableOperation(fetchBytes(), async () => {
        canceled = true;
      });
    };
    for (const scheme of ['http', 'https']) {
      library.net.NetworkingEngine.registerScheme(
        scheme,
        broker,
        library.net.NetworkingEngine.PluginPriority.APPLICATION,
        true
      );
    }
  }
  return {
    adaptive: new library.Player(),
    recoverable: library.util.Error.Severity.RECOVERABLE
  };
}

/** No remote URL becomes a local path. The native session is released even if
 * a different title was selected while the extractor was still responding. */
export async function attachNetwork(
  element: HTMLMediaElement,
  entry: LibraryEntry,
  offset: number,
  signal: AbortSignal
) {
  if (!isTauri()) {
    if (!signal.aborted && entry.webpageUrl) {
      element.src = entry.webpageUrl;
      element.load();
    }
    return;
  }
  let session: Session | undefined;
  let player: shaka.Player | undefined;
  const release = () => {
    if (player) {
      void player.destroy().catch(() => undefined);
      player = undefined;
    }
    if (session) {
      if (networkState.getState().tracks?.owner === session.id)
        networkState.setState({ tracks: undefined });
      void invoke('online_close', { id: session.id }).catch(() => undefined);
      session = undefined;
    }
  };
  signal.addEventListener('abort', release, { once: true });
  try {
    // A phone reference is valid only while the peer shares this item.
    // Resolve a shared page by its scoped ID, never as a standalone preview.
    const phone = entry.phoneStream;
    session = await invoke<Session>(
      phone && !phone.webStream ? 'nearby_phone_open' : 'online_open',
      entry.preview && !phone ? { preview: previewOf(entry) } : { id: entry.id }
    );
    if (signal.aborted) {
      release();
      return;
    }
    const { id, kind, live } = session;
    const tracks: NetworkTracks = {
      item: activeCard(entry).id,
      owner: id,
      live,
      label:
        phone && !phone.webStream ? entry.sourceLabel : networkLabel(session),
      selected: -1,
      choices: [],
      select: () => {}
    };
    networkState.setState({ tracks });
    if (kind === 'direct') {
      element.src = convertFileSrc(id, 'kavastream');
      element.load();
      return;
    }
    const { adaptive, recoverable } = await adaptivePlayer();
    player = adaptive;
    if (signal.aborted) {
      release();
      return;
    }
    adaptive.configure({
      streaming: {
        bufferingGoal: 22,
        bufferBehind: 12,
        rebufferingGoal: 2,
        lowLatencyMode: false
      },
      manifest: { retryParameters: { maxAttempts: 2 } },
      abr: { enabled: true }
    });
    const network = adaptive.getNetworkingEngine();
    if (!network) throw new Error(i18n.t('listening.adaptiveMissing'));
    network.registerRequestFilter((_type, request) => {
      requests.set(request, id);
    });
    adaptive.addEventListener('error', (event) => {
      const detail = (event as CustomEvent<shaka.util.Error>).detail;
      if (!signal.aborted && detail?.severity !== recoverable)
        element.dispatchEvent(new Event('error'));
    });
    await adaptive.attach(element);
    if (signal.aborted) return;
    await adaptive.load(
      session.master,
      live ? null : offset,
      kind === 'hls' ? 'application/vnd.apple.mpegurl' : 'application/dash+xml'
    );
    if (signal.aborted) return;
    const variants = adaptive.getVariantTracks();
    const detectedLive = live || adaptive.isLive();
    if (networkState.getState().tracks?.owner !== id) return;
    networkState.setState({
      tracks: {
        ...tracks,
        item: activeCard(entry).id,
        live: detectedLive,
        label: networkLabel({ kind, live: detectedLive }),
        choices: variants.map((v) => ({
          id: v.id,
          label: [
            v.height ? v.height + 'p' : i18n.t('listening.audio'),
            v.language !== 'und' ? v.language : '',
            i18n.t('listening.bitrate', {
              value: Math.round(v.bandwidth / 1000)
            })
          ]
            .filter(Boolean)
            .join(' · ')
        })),
        select: (choice) => {
          const current = networkState.getState().tracks;
          if (signal.aborted || current?.owner !== id) return;
          const variant = variants.find((v) => v.id === choice);
          adaptive.configure({ abr: { enabled: !variant } });
          if (variant) adaptive.selectVariantTrack(variant, true, 1);
          networkState.setState({
            tracks: { ...current, selected: variant?.id ?? -1 }
          });
        }
      }
    });
  } catch (error) {
    release();
    if (!signal.aborted) {
      if (entry.phoneStream)
        throw new Error(i18n.t('link.phoneStreamUnavailable'));
      throw typeof error === 'string' ? new Error(error) : error;
    }
  }
}
