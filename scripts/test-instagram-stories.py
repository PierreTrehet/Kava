"""Offline checks against the same yt-dlp zipapp that ships with Kava."""
import json
import runpy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'android/app/build/generated/kava/assets/yt-dlp'))
story = runpy.run_path(str(ROOT / 'shared/kava_stories.py'))
ExtractorError = story['ExtractorError']
from yt_dlp import YoutubeDL


def tray(name, *items):
    return {'user': {'username': name, 'pk': '81'}, 'items': list(items)}


def page(*trays):
    return '<script>' + json.dumps({
        'user': {'username': 'viewer'},
        'xdt_api__v1__feed__reels_media': {'reels_media': trays},
    }) + '</script>'


def video(pk, **props):
    return {'pk': str(pk), 'media_type': 2, 'user': {}, 'video_versions': [{
        'id': 'direct', 'url': 'https://media.cdninstagram.com/sample.mp4',
        'width': 360, 'height': 640,
    }], **props}


class Stories(unittest.TestCase):
    def extract(self, body, pk='', flat=False, selected=()):
        class OfflineIE(story['KavaInstagramStoryIE']):
            def _download_webpage(self, *args, **kwargs):
                return body

            def _download_json(self, *args, **kwargs):
                raise AssertionError('unexpected network request')

        with YoutubeDL({'quiet': True, 'extract_flat': flat,
                        'extractor_args': {'offline': {'selected': selected}}}, auto_init=False) as ydl:
            return OfflineIE(ydl)._real_extract(f'https://www.instagram.com/stories/demo/{pk}')

    def test_specific_story_in_second_tray(self):
        body = page(tray('another', video(42)), tray('DeMo', video(41), video(42)))
        item = self.extract(body, '42/')
        self.assertEqual(item['id'], 'q')
        self.assertEqual(item['channel'], 'DeMo')
        self.assertEqual(len(item['formats']), 1)
        self.assertNotIn('entries', item)

    def test_collection_keeps_unique_available_videos_in_source_order(self):
        body = page(tray('demo', video(91), {'pk': '66', 'media_type': 1},
                         None, video(91), video(92, has_drm=True), video(93)))
        self.assertEqual([x['id'] for x in self.extract(body)['entries']], ['Bb', 'Bd'])

    def test_missing_photo_or_other_account_never_falls_through(self):
        for html in ['<html/>', '"reels_media":[oops', page(tray('other', video(42))),
                     page(tray('demo', video(41), {'pk': '42', 'media_type': 1})),
                     page(tray('demo', video(43))), page(tray('demo', video(42, has_drm=True)))]:
            with self.subTest(html=html), self.assertRaises(ExtractorError):
                self.extract(html, '42/')

    def test_never_offer_a_silent_story_as_a_success(self):
        for extras in [{'has_audio': False}, {'story_music_stickers': [{}]}]:
            with self.subTest(extras=extras), self.assertRaisesRegex(ExtractorError, 'KAVA_AUDIO_UNAVAILABLE'):
                self.extract(page(tray('demo', video(42, **extras))), '42/')

    def test_mixed_tray_flags_unavailable_audio_and_guards_retries(self):
        html = page(tray('demo', video(91, has_audio=False), video(92, has_audio=True),
                         video(93, story_music_stickers=[{}])))
        preview = self.extract(html, flat=True)['entries']
        self.assertEqual([f['id'] for f in preview], ['Bb', 'Bc', 'Bd'])
        self.assertEqual([f.get('kava_audio_issue') for f in preview], ['missing', None, 'music'])
        self.assertNotIn('formats', preview[0])
        self.assertNotIn('formats', preview[2])
        self.assertEqual([x['id'] for x in self.extract(html, selected=['Bc'])['entries']], ['Bc'])
        with self.assertRaisesRegex(ExtractorError, 'KAVA_AUDIO_UNAVAILABLE_MUSIC'):
            self.extract(html, selected=['Bd'])

    def test_only_a_flat_preview_exposes_disabled_rows(self):
        html = page(tray('demo', video(91, has_audio=False), video(92, has_audio=True),
                         video(93, story_music_stickers=[{}])))
        for mode in ('discard', 'discard_in_playlist', False):
            with self.subTest(mode=mode):
                self.assertEqual([x['id'] for x in self.extract(html, flat=mode)['entries']], ['Bc'])
        self.assertEqual([x['id'] for x in self.extract(html, flat='in_playlist')['entries']],
                         ['Bb', 'Bc', 'Bd'])

    def test_explicit_audio_beats_direct_with_unknown_sound(self):
        streams = [
            {'vcodec': 'none', 'acodec': 'mp4a'},
            {'vcodec': 'avc1', 'acodec': 'none'},
            {'vcodec': 'avc1'},
            {'vcodec': 'avc1', 'acodec': 'none', 'has_drm': True},
        ]
        self.assertEqual(story['_allowed_formats']({}, streams), streams[:2])
        self.assertEqual(story['_allowed_formats']({}, [streams[2]]), [streams[2]])
        self.assertEqual(story['_allowed_formats']({'music_metadata': {'track': True}}, streams), [])
        self.assertEqual(story['_allowed_formats']({}, streams[1:2]), [])
        self.assertEqual(story['_allowed_formats']({}, streams[:1]), [])

    def test_scope(self):
        ie = story['KavaInstagramStoryIE']
        self.assertTrue(ie.suitable('https://www.instagram.com/stories/demo/42/'))
        self.assertTrue(ie.suitable('https://instagram.com/stories/demo/'))
        for url in ['https://www.instagram.com/stories/highlights/456/',
                    'https://www.instagram.com/reel/abc/', 'http://instagram.com/stories/demo/']:
            self.assertFalse(ie.suitable(url))


if __name__ == '__main__':
    unittest.main()
