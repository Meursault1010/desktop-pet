"""Audit the historical calibration and the assets used by current players."""
import json
import math
import unittest
from pathlib import Path

from PIL import Image

from calibrate_action_scale import apply_image, bounds, digest, map_point

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT / 'assets'
ARCHIVE = ROOT / 'action-work/scale-calibration'
# These production clips still use the original calibrated raster output.
CALIBRATED_RUNTIME_CLIPS = ('reading-pose-2', 'lazy-roll-toward', 'lazy-roll-away')


class ScaleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.profile = json.loads((ROOT / 'scale_calibration.json').read_text(encoding='utf-8'))
        cls.report = json.loads((ARCHIVE / 'report.json').read_text(encoding='utf-8'))
        cls.entries = json.loads((ASSETS / 'actions/catalog.json').read_text(encoding='utf-8'))

    def test_calibration_report_covers_reviewed_clips(self):
        expected = {
            f'{group}/{key}'
            for group in ('actions', 'motion', 'drag', 'icon', 'legacy')
            for key in self.profile[group]
        }
        # The archive includes the old action-import staging directory.
        self.assertEqual(set(self.report) - {'actions/files'}, expected)
        for key in self.report:
            with self.subTest(key=key):
                self.assertTrue((ARCHIVE / 'originals' / key).is_dir())

    def test_calibrated_runtime_clips_keep_their_uniform_transform(self):
        for key in CALIBRATED_RUNTIME_CLIPS:
            directory = ASSETS / 'actions' / key
            record = self.report[f'actions/{key}']
            paths = sorted(directory.glob('[0-9][0-9].png'))
            with self.subTest(clip=key):
                self.assertEqual(len(paths), record['frames'])
                self.assertEqual(digest(paths), record['output_hash'])
                for path in paths:
                    original = ARCHIVE / 'originals/actions' / key / path.name
                    with Image.open(path) as image, Image.open(original) as source:
                        self.assertEqual(
                            image.convert('RGBA').tobytes(),
                            apply_image(source, record['transform']).tobytes(),
                        )

    def test_runtime_atlas_frames_match_source_and_have_transparent_margins(self):
        for entry in self.entries:
            key = entry['id']
            directory = ASSETS / 'actions' / key
            columns, size, count = entry['columns'], entry['cell'], entry['frames']
            with self.subTest(clip=key):
                self.assertTrue(entry.get('scale_calibrated') or entry.get('authored_motion'))
                with Image.open(ASSETS / entry['atlas']) as source:
                    atlas = source.convert('RGBA')
                self.assertEqual(atlas.size, (columns * size, math.ceil(count / columns) * size))
                # This dance stores its drawings only in the atlas.
                has_numbered_frames = key != 'music-waltz'
                if has_numbered_frames:
                    self.assertEqual(len(list(directory.glob('[0-9][0-9].png'))), count)
                for index in range(count):
                    left, top = index % columns * size, index // columns * size
                    frame = atlas.crop((left, top, left + size, top + size))
                    box = bounds(frame)
                    self.assertIsNotNone(box, index + 1)
                    self.assertTrue(min(box[:2]) >= 1 and max(box[2:]) <= size - 1, (index + 1, box))
                    if has_numbered_frames:
                        path = directory / f'{index + 1:02}.png'
                        with Image.open(path) as source:
                            self.assertEqual(source.size, frame.size, index + 1)
                            # Atlas compositing discards RGB under zero alpha.
                            clean = Image.new('RGBA', frame.size)
                            clean.alpha_composite(source.convert('RGBA'))
                            clean_cell = Image.new('RGBA', frame.size)
                            clean_cell.alpha_composite(frame)
                            self.assertTrue(clean.tobytes() == clean_cell.tobytes(), index + 1)

    def test_console_mirror_is_lossless_webp_without_frames(self):
        for entry in self.entries:
            key = entry['id']
            folder = ROOT / 'frontend/public/actions' / key
            with self.subTest(clip=key):
                self.assertFalse(list(folder.glob('[0-9][0-9].png')), 'numbered frames shipped')
                with Image.open(ASSETS / entry['atlas']) as source, Image.open(folder / 'atlas.webp') as mirror:
                    self.assertEqual(source.size, mirror.size)
                    self.assertTrue(source.convert('RGBA').tobytes() == mirror.convert('RGBA').tobytes())
                with Image.open(folder / 'poster.webp') as poster:
                    self.assertLessEqual(max(poster.size), 512)

    def test_calibrated_motion_and_drag_support_coordinates(self):
        for group, filename in [('motion', 'motion-v2/clips.json'), ('drag', 'drag-resist/poses.json')]:
            original = json.loads((ARCHIVE / f'originals/{group}-metadata.json').read_text(encoding='utf-8'))
            current = json.loads((ASSETS / filename).read_text(encoding='utf-8'))
            for key, old in original.items():
                transform = self.report[f'{group}/{key}']['transform']
                for field in ('hand', 'contact'):
                    if field in old:
                        with self.subTest(group=group, pose=key, field=field):
                            self.assertEqual(current[key][field], map_point(old[field], transform, normalized=field != 'hand'))

    def test_authored_icon_contacts_are_near_the_supporting_art(self):
        directory = ASSETS / 'icon-interactions'
        poses = json.loads((directory / 'poses.json').read_text(encoding='utf-8'))
        self.assertEqual(set(poses), set(self.profile['icon']))
        for key, pose in poses.items():
            with self.subTest(pose=key), Image.open(directory / key / 'base.png') as image:
                x, y = pose['contact']
                self.assertTrue(0 <= x < 1 and 0 <= y < 1)
                x, y = int(x * image.width), int(y * image.height)
                # The anchor can fall inside a small gap between opaque pixels.
                alpha = image.getchannel('A').crop((x - 4, y - 4, x + 5, y + 5))
                self.assertGreaterEqual(alpha.getextrema()[1], 16)

    def test_reviewed_neutral_standing_heights(self):
        height = self.profile['reference']['standing_height']
        standing = set(self.profile['actions']) - set(self.profile['nonstanding'])
        for key in sorted(standing):
            with self.subTest(clip=key), Image.open(ASSETS / 'actions' / key / '01.png') as image:
                _, top, _, bottom = bounds(image)
                self.assertLessEqual(abs(bottom - top - height), 19)

    def test_lazy_roll_loops_close(self):
        for key in ('lazy-roll-toward', 'lazy-roll-away'):
            directory = ASSETS / 'actions' / key
            with self.subTest(clip=key):
                self.assertEqual((directory / '01.png').read_bytes(), (directory / '12.png').read_bytes())


if __name__ == '__main__':
    unittest.main()
