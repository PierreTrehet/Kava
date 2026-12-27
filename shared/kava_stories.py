"""Read the current story tray embedded in the authorized Instagram page."""
import json
import re

from yt_dlp.extractor.instagram import InstagramStoryIE
from yt_dlp.utils import ExtractorError


def _tray(html, username):
    # Several accounts (including the viewer) can appear before the author.
    # Decode the structured list, never the first arbitrary "user" object.
    decoder = json.JSONDecoder()
    for match in re.finditer(r'"reels_media"\s*:\s*(?=\[)', html):
        try:
            reels, _ = decoder.raw_decode(html, match.end())
        except (ValueError, RecursionError):
            continue
        for reel in reels:
            if not isinstance(reel, dict) or not isinstance(reel.get('items'), list):
                continue
            owner = reel.get('user')
            if (isinstance(owner, dict)
                    and str(owner.get('username')).lower() == username.lower()
                    and not str(reel.get('id')).startswith('highlight:')):
                return reel
    raise ExtractorError('Instagram story tray unavailable', expected=True)


def _added_music(item):
    return any(value and 'music' in key for key, value in item.items())


def _allowed_formats(item, formats):
    # A soundtrack added to a story isn't an independent original recording.
    if _added_music(item):
        return []
    clear = [f for f in formats if not f.get('has_drm')]
    audio = [f for f in clear if f.get('vcodec') == 'none' and f.get('acodec') != 'none']
    video = [f for f in clear if f.get('vcodec') != 'none']
    # A direct MP4 may have no audio despite its format metadata. Prefer
    # the explicitly paired DASH tracks even if a direct URL sorts first.
    if audio and any(f.get('acodec') == 'none' for f in video):
        return [f for f in clear if f.get('vcodec') == 'none' or f.get('acodec') == 'none']
    # Direct-only stories are checked for actual sound after download.
    return [f for f in video if f.get('acodec') != 'none']


class KavaInstagramStoryIE(InstagramStoryIE):
    IE_NAME = 'kava:instagram:story'
    _VALID_URL = (r'https://(?:www\.)?instagram\.com/stories/'
                  r'(?P<user>(?!highlights(?:/|$))[A-Za-z0-9_.]+)(?:/(?P<id>[0-9]+))?/?$')

    def _real_extract(self, url):
        username, requested = self._match_valid_url(url).group('user', 'id')
        reel = _tray(self._download_webpage(url, requested or username), username)
        owner = reel['user']
        selected = set(self._configuration_arg('selected', casesense=True))
        # yt-dlp's "discard" modes still resolve URLs. Disabled rows belong
        # only in a flat preview and must never become download requests.
        preview = self.get_param('extract_flat') in (True, 'in_playlist')
        entries, seen = [], set()
        for item in reel['items']:
            if not isinstance(item, dict) or item.get('has_drm') or item.get('is_live'):
                continue
            pk = str(item.get('pk') or item.get('id') or '').split('_')[0]
            if not re.fullmatch(r'[1-9][0-9]{0,18}', pk) or pk in seen:
                continue
            if (requested and pk != requested) or item.get('media_type') == 1:
                continue
            if not item.get('video_versions') and not item.get('video_dash_manifest'):
                continue
            info = self._extract_product({**item, 'user': owner, 'pk': pk}, get_comments=False)
            if selected and info['id'] not in selected:
                continue
            info['formats'] = _allowed_formats(item, info.get('formats') or [])
            info['title'] = f'Story · @{username} · {pk}'
            info['webpage_url'] = f'https://www.instagram.com/stories/{username}/{pk}/'
            if not info['formats']:
                music = _added_music(item)
                if requested or selected:
                    reason = 'KAVA_AUDIO_UNAVAILABLE_MUSIC' if music else 'KAVA_AUDIO_UNAVAILABLE'
                    raise ExtractorError(reason, expected=True)
                if not preview:
                    continue
                # Only preview metadata. No signed media URL is needed for a disabled row.
                info = self.url_result(info['webpage_url'], video_id=info['id'],
                                       video_title=info['title'], duration=info.get('duration'),
                                       kava_audio_issue='music' if music else 'missing')
            if requested:
                return info
            seen.add(pk)
            entries.append(info)

        if requested or not entries:
            raise ExtractorError('No matching Instagram story video', expected=True)
        return self.playlist_result(entries, playlist_id=username.lower(),
                                    playlist_title=f'Stories · @{username}')
