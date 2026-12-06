"""Re-encode only the frozen desktop pet's referenced atlases."""

import argparse
import hashlib
import io
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image
from PySide6.QtCore import QCoreApplication
from PySide6.QtGui import QImage


def digest(data):
    return hashlib.sha256(data).hexdigest()


def replace(path, data):
    # PyInstaller may reuse a source file. Replace the directory entry so
    # modifying the distribution never changes a source catalog in place.
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_bytes(data)
    temp.replace(path)


def save_json(path, data):
    replace(path, (json.dumps(data, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))


def equivalent(png, webp):
    # Compare the pixels Qt will use, including alpha and color-space metadata.
    pixel_format = QImage.Format.Format_RGBA8888
    before = QImage.fromData(png).convertToFormat(pixel_format)
    after = QImage.fromData(webp).convertToFormat(pixel_format)
    return (not before.isNull() and not after.isNull() and before.size() == after.size()
            and before.colorSpace() == after.colorSpace() and before.constBits() == after.constBits())


def encode(original):
    with Image.open(io.BytesIO(original)) as image:
        if image.n_frames != 1:
            return None
        rgba = image.convert('RGBA')
        options = {key: image.info[key] for key in ('icc_profile', 'exif', 'xmp') if image.info.get(key)}
        buffer = io.BytesIO()
        rgba.save(buffer, format='WEBP', lossless=True, exact=True, method=2, **options)
        candidate = buffer.getvalue()
        if len(candidate) >= len(original) or not equivalent(original, candidate):
            return None
        with Image.open(io.BytesIO(candidate)) as decoded:
            if rgba.tobytes() != decoded.convert('RGBA').tobytes():
                return None
        return candidate


def convert(path, assets, expected):
    if path.suffix != '.png' or not path.resolve().is_relative_to(assets):
        return None
    target = path.with_suffix('.webp')
    if target.exists():
        return None
    original = path.read_bytes()
    provenance = digest(original)
    if expected and provenance != expected:
        # Preserve the source unchanged when the reviewed hash is stale.
        return None
    encoded = encode(original)
    if encoded is None:
        return None
    replace(target, encoded)
    return target, provenance, digest(encoded), len(original) - len(encoded)


def optimize(assets):
    assets = assets.resolve()
    catalog_path = assets / 'actions/catalog.json'
    motion_path = assets / 'action-motion/manifest.json'
    catalog = json.loads(catalog_path.read_text(encoding='utf-8'))
    motion = json.loads(motion_path.read_text(encoding='utf-8'))
    source_hashes = motion['source_sha256']
    jobs = {assets / action['atlas']: source_hashes.get(action['id']) for action in catalog}
    for transition in motion['pairs'].values():
        jobs.setdefault(motion_path.parent / transition['file'], None)

    def run(job):
        path, expected = job
        return path, convert(path, assets, expected)

    with ThreadPoolExecutor(max_workers=min(4, os.cpu_count() or 1)) as pool:
        converted = {path: result for path, result in pool.map(run, jobs.items()) if result}

    for action in catalog:
        result = converted.get(assets / action['atlas'])
        if result:
            path, original, packaged, _ = result
            action['atlas'] = path.relative_to(assets).as_posix()
            action['atlas_source_sha256'] = original
            action['atlas_sha256'] = packaged

    for transition in motion['pairs'].values():
        result = converted.get(motion_path.parent / transition['file'])
        if result:
            transition['file'] = result[0].relative_to(motion_path.parent).as_posix()

    if converted:
        save_json(catalog_path, catalog)
        save_json(motion_path, motion)
        for path in converted:
            path.unlink()
    saved = sum(result[3] for result in converted.values())
    print(f'Losslessly optimized {len(converted)} frozen atlases, saving {saved:,} bytes.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('frozen_backend', type=Path)
    root = parser.parse_args().frozen_backend.resolve()
    internal = root / '_internal'
    if not (root / 'yuki-backend.exe').is_file():
        parser.error('expected a generated yuki-backend directory')
    if not (internal / 'PySide6/plugins/imageformats/qwebp.dll').is_file():
        parser.error('the frozen Windows backend must include the Qt WebP decoder')
    app = QCoreApplication(sys.argv)
    optimize(internal / 'assets')


if __name__ == '__main__':
    main()
