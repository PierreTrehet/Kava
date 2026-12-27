"""Private offline fixture. The test sets media_dir and imports the bundled yt-dlp."""
import io
import json
from pathlib import Path
from urllib.parse import urlsplit

from yt_dlp import YoutubeDL, main
from yt_dlp.networking import Response

BASE = 'https://media.example.invalid/'
DASH = f'''<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1S">
<Period duration="PT1S">
<AdaptationSet mimeType="video/mp4" contentType="video">
<Representation id="picture" codecs="avc1.4d401f" bandwidth="240000" height="320" width="180">
<BaseURL>{BASE}picture.mp4</BaseURL></Representation></AdaptationSet>
<AdaptationSet mimeType="audio/mp4" contentType="audio">
<Representation id="sound" codecs="mp4a.40.2" bandwidth="96000" audioSamplingRate="44100">
<BaseURL>{BASE}sound.m4a</BaseURL></Representation></AdaptationSet>
</Period></MPD>'''


def video(pk, filename, **kwargs):
    return {
        'pk': str(pk), 'media_type': 2, 'video_duration': 1, 'video_codec': 'avc1',
        'video_versions': [{'id': 'direct', 'url': BASE + filename, 'width': 180, 'height': 320}],
        **kwargs,
    }


def offline(self, request):
    url = request.url
    source = urlsplit(url)
    if source.hostname == 'www.instagram.com' and source.path.startswith('/stories/demo/'):
        items = [
            video(42, 'direct.mp4', has_audio=True),
            video(43, 'unknown.mp4', video_dash_manifest=DASH),
            video(44, 'never.mp4', has_audio=False),
            video(45, 'never.mp4', story_music_stickers=[{}]),
            video(46, 'silence.mp4'),  # unlabeled silent direct file
            video(47, 'direct.mov', has_audio=True),
        ]
        data = json.dumps({'user': {'username': 'viewer'}, 'reels_media': [
            {'user': {'username': 'demo', 'pk': '17'}, 'items': items}
        ]}).encode()
        mime = 'text/html'
    elif url.startswith(BASE) and source.path in ('/picture.mp4', '/direct.mp4', '/sound.m4a', '/silence.mp4', '/direct.mov'):
        data = (Path(media_dir) / source.path[1:]).read_bytes()
        mime = {'.m4a': 'audio/mp4', '.mov': 'video/quicktime'}.get(Path(source.path).suffix, 'video/mp4')
    else:
        raise AssertionError('Unexpected request outside the offline fixture')
    return Response(io.BytesIO(data), url, {'Content-Length': str(len(data)), 'Content-Type': mime})


YoutubeDL.urlopen = offline
if __name__ == '__main__':
    main()
