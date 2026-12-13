"""Check the Windows payload using the exact shipped executables and model parts."""

import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile

from PIL import Image, ImageDraw, ImageFont


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def invoke(executable, args, payload, profile):
    env = dict(os.environ, QT_QPA_PLATFORM="offscreen", PET_HOST="electron",
               PET_OVERVIEW_PREVIEW="opt-in", YUKI_USER_DATA=str(profile), PYTHONIOENCODING="utf-8")
    run = subprocess.run([str(executable), *args], cwd=executable.parent,
                         input=payload, capture_output=True, text=True, encoding="utf-8",
                         errors="replace", timeout=90, env=env, creationflags=subprocess.CREATE_NO_WINDOW)
    require(run.returncode == 0, f"{executable.name} failed ({run.returncode}): {run.stderr[-500:]}")
    return [json.loads(line) for line in run.stdout.splitlines() if line.startswith("{")]


def verify(app, parts):
    manifest = json.loads((app / "release-manifest.json").read_text(encoding="utf-8-sig"))
    version = json.loads((app / "resources/app/package.json").read_text(encoding="utf-8"))["version"]
    require(manifest["version"] == "v" + version, "App and release versions differ")
    require(not any(app.rglob("*.gguf")), "Split package contains model weights")
    model = hashlib.sha256()
    for index in ("01", "02"):
        part = parts / f"yuki-model-v{version}.part{index}"
        require(0 < part.stat().st_size < 2**31, f"Incorrect part size {part.name}")
        with part.open("rb") as stream:
            for chunk in iter(lambda: stream.read(8 * 1024**2), b""):
                model.update(chunk)
    require(model.hexdigest() == manifest["modelSha256"], "Model parts do not reconstruct the model")
    backend = app / "resources/pet/python"
    assets = backend / "_internal/assets"
    catalog = json.loads((assets / "actions/catalog.json").read_text(encoding="utf-8"))
    motion = json.loads((assets / "action-motion/manifest.json").read_text(encoding="utf-8"))
    for action in catalog:
        atlas = assets / action["atlas"]
        require(atlas.is_file(), f"Missing atlas for {action['id']}")
        if action.get("atlas_sha256"):
            require(hashlib.sha256(atlas.read_bytes()).hexdigest() == action["atlas_sha256"],
                    f"Changed atlas for {action['id']}")
    for transition in motion["pairs"].values():
        require((assets / "action-motion" / transition["file"]).is_file(), "Missing transition")
    for name in ("waltz-preview", "waltz-travel-preview"):
        require(not (assets / "actions" / name).exists(), "Draft art in release")
    with tempfile.TemporaryDirectory(prefix="yuki-frozen-") as directory:
        profile = Path(directory)
        commands = "".join(json.dumps({"id": name, "name": name}) + "\n"
                           for name in ("get_state", "shutdown"))
        events = invoke(backend / "yuki-backend.exe", ["--settings-file", str(profile / "pet.ini")],
                        commands, profile)
        require(any(e.get("type") == "ready" for e in events), "No backend ready event")
        require(any(e.get("id") == "get_state" and e.get("ok") for e in events), "No pet state")
        image = Image.new("RGB", (520, 110), "white")
        font = ImageFont.truetype(str(Path(os.environ["WINDIR"]) / "Fonts/arial.ttf"), 55)
        ImageDraw.Draw(image).text((20, 15), "Yuki desktop", font=font, fill="black")
        buf = io.BytesIO()
        image.save(buf, format="PNG")
        request = json.dumps({"image": base64.b64encode(buf.getvalue()).decode(), "screenText": True})
        rows = invoke(app / "resources/ocr/yuki-ocr.exe", [], request, profile)
        require(rows and "desktop" in rows[-1].get("text", "").lower(), "Frozen OCR smoke failed")
    print(f"Verified Yuki {version}, both model parts, {len(catalog)} actions, "
          f"{len(motion['pairs'])} transitions, backend IPC and offline OCR.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("parts", type=Path)
    options = parser.parse_args()
    verify(options.candidate.resolve(), options.parts.resolve())
