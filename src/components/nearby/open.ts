export type NearbySelection = {
  ids?: string[];
  playlistIds?: string[];
  queue?: boolean;
  mode?: 'send' | 'share';
};

export const nearbyEvent = 'kava-nearby-open';

export function openNearby(selection: NearbySelection = {}) {
  window.dispatchEvent(new CustomEvent(nearbyEvent, { detail: selection }));
}
