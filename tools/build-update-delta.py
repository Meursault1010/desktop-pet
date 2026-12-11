"""Build an exact-version, file-level Windows update from two portable ZIPs."""

import argparse
import hashlib
import json
import re
import shutil
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = "yuki-win32-x64/"
MAX_EXPANDED = 3 * 1024**3
BLOCK_SIZE = 1024 * 1024
INVALID_PART = re.compile(
    r'^[ ]|[<>:"|?*\x00-\x1f]|[. ]$|^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)',
    re.IGNORECASE,
)
INSTALLER_FILES = re.compile(r"^(?:setup-install\.ini|enable-local-model|unins\d+\..+|\.yuki-update-files\.txt)$", re.I)


def inventory(archive, version):
    manifest = json.loads(archive.read(ROOT + "release-manifest.json"))
    package = json.loads(archive.read(ROOT + "resources/app/package.json"))
    if manifest["version"] != f"v{version}" or package["version"] != version or package["name"] != "yuki":
        raise ValueError(f"Unexpected release version: {version}")
    result = {}
    expanded = 0
    for entry in archive.infolist():
        name = entry.filename.replace("\\", "/")
        if name.endswith("/"):
            continue
        relative = name.removeprefix(ROOT)
        if relative == name or any(not part or INVALID_PART.search(part) for part in relative.split("/")):
            raise ValueError(f"Invalid Windows release path: {name}")
        if relative.lower().endswith(".gguf") or INSTALLER_FILES.fullmatch(relative.split("/")[0]):
            raise ValueError(f"Unexpected installer or model file in portable ZIP: {name}")
        key = relative.lower()
        if key in result or entry.external_attr & 0x400 or (entry.external_attr >> 16) & 0xF000 == 0xA000:
            raise ValueError(f"Duplicate or linked file: {name}")
        expanded += entry.file_size
        if expanded > MAX_EXPANDED:
            raise ValueError("Expanded app exceeds the updater limit")
        with archive.open(entry) as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        result[key] = (relative, digest, entry)
    return result


def changed_blocks(previous, current, before, after):
    if before.file_size != after.file_size:
        return []
    blocks = []
    with previous.open(before) as left, current.open(after) as right:
        for offset in range(0, after.file_size, BLOCK_SIZE):
            if left.read(BLOCK_SIZE) != right.read(BLOCK_SIZE):
                blocks.append(offset // BLOCK_SIZE)
    if not blocks or len(blocks) * BLOCK_SIZE >= after.file_size // 2:
        return []
    return blocks


def build(base_zip, target_zip, base, target, output):
    with ZipFile(base_zip) as previous, ZipFile(target_zip) as current:
        old = inventory(previous, base)
        new = inventory(current, target)
        if any(old[key][0] != new[key][0] for key in old.keys() & new.keys()):
            raise ValueError("Rename paths using more than just a change of case")
        files = []
        temporary = output.with_suffix(".partial")
        try:
            with ZipFile(temporary, "w", compression=ZIP_DEFLATED, compresslevel=6) as patch:
                for key, (name, digest, entry) in sorted(new.items()):
                    unchanged = key in old and old[key][1] == digest
                    item = {
                        "path": name, "sha256": digest, "size": entry.file_size,
                        "payload": not unchanged, "added": key not in old,
                    }
                    files.append(item)
                    if not unchanged:
                        blocks = []
                        if key == "yuki.exe" and key in old:
                            blocks = changed_blocks(previous, current, old[key][2], entry)
                        with current.open(entry) as source, patch.open(f"files/{name}", "w") as destination:
                            if blocks:
                                item["blocks"] = blocks
                                item["baseSha256"] = old[key][1]
                                for block in blocks:
                                    source.seek(block * BLOCK_SIZE)
                                    destination.write(source.read(BLOCK_SIZE))
                            else:
                                shutil.copyfileobj(source, destination, length=BLOCK_SIZE)
                patch.writestr("delta.json", json.dumps({
                    "schema": 1, "base": base, "target": target, "files": files,
                    "remove": [old[key][0] for key in sorted(old.keys() - new.keys())],
                }, ensure_ascii=False, separators=(",", ":")))
            if temporary.stat().st_size >= Path(target_zip).stat().st_size:
                output.unlink(missing_ok=True)
                print(f"{base} -> {target}: the full package is smaller; skipped the delta")
                return
            temporary.replace(output)
        finally:
            temporary.unlink(missing_ok=True)
    print(f"{base} -> {target}: {sum(item['payload'] for item in files)}/{len(files)} files, {output.stat().st_size:,} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base_zip")
    parser.add_argument("target_zip")
    parser.add_argument("base")
    parser.add_argument("target")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    versions = (args.base, args.target)
    if any(not re.fullmatch(r"(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}", v) for v in versions):
        parser.error("Expected stable versions without a v prefix")
    if tuple(map(int, args.base.split("."))) >= tuple(map(int, args.target.split("."))):
        parser.error("Target must be newer than base")
    build(args.base_zip, args.target_zip, args.base, args.target, args.output)
