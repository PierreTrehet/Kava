// Public examples shared by the lightweight check and the media smoke test.
const youtube = {
  url: 'https://www.youtube.com/watch?v=b1M7sm3fKR4',
  attribution:
    'USGS, Kīlauea Volcano — Fissure 8 Lava Fountain, public domain (US)',
  source:
    'https://www.usgs.gov/media/videos/kilauea-volcano-fissure-8-lava-fountain',
  duration: 25
};
export const media = [
  { ...youtube, id: 'youtube-mp3', audio: true },
  { ...youtube, id: 'youtube', shape: 'wide' },
  {
    id: 'x',
    url: 'https://x.com/USGSVolcanoes/status/1600252502217211904',
    attribution:
      'L. Gallant, USGS Hawaiian Volcano Observatory, Mauna Loa Fissure 3 Lava Channel, public domain (US)',
    source:
      'https://www.usgs.gov/media/videos/december-5-2022-mauna-loa-fissure-3-lava-channel',
    duration: 10,
    shape: 'wide'
  },
  {
    id: 'instagram',
    url: 'https://www.instagram.com/p/C6uUxusvGfe/',
    attribution:
      'Office of Rep. Dan Goldman, Small Business Week, 2024-05-08, PD-USGov-Congress (US)',
    source:
      'https://commons.wikimedia.org/wiki/File:Dan_Goldman_-_Small_Business_Week,_May_2024.webm',
    duration: 33,
    shape: 'portrait'
  }
];
