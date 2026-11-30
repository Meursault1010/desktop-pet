"""Offline CPU OCR worker. One image on stdin; one JSON result on stdout."""
import base64
import json
import sys


def merge_screen_rows(result):
    """Group word boxes by vertical overlap and join each visual line."""
    lines = []
    words = []
    for box, value, _confidence in result:
        left = min(point[0] for point in box)
        top = min(point[1] for point in box)
        bottom = max(point[1] for point in box)
        if bottom > top and str(value).strip():
            words.append((top, bottom, left, str(value).strip()))
    for top, bottom, left, value in sorted(words):
        if lines:
            row_top, row_bottom, parts = lines[-1]
            overlap = min(bottom, row_bottom) - max(top, row_top)
            if overlap >= 0.55 * min(bottom - top, row_bottom - row_top):
                lines[-1] = min(top, row_top), max(bottom, row_bottom), parts + [(left, value)]
                continue
        lines.append((top, bottom, [(left, value)]))
    return [" ".join(value for _, value in sorted(parts)) for _, _, parts in lines]


def main():
    import cv2
    import numpy as np
    from rapidocr_onnxruntime import RapidOCR

    request = json.loads(sys.stdin.buffer.read(16 * 1024 * 1024))
    raw = base64.b64decode(request["image"], validate=True)
    if len(raw) > 10 * 1024 * 1024:
        raise ValueError("Image exceeds 10 MB")
    image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    if image is None or image.shape[0] * image.shape[1] > 24000000:
        raise ValueError("Invalid image or exceeds 24 megapixels")
    if image.ndim == 3 and image.shape[2] == 4:
        alpha = image[:, :, 3:4].astype(np.float32) / 255
        image = (image[:, :, :3] * alpha + 255 * (1 - alpha)).astype(np.uint8)
    screen_text = request.get("screenText") is True
    if screen_text and image.shape[0] <= 160:
        # Short crops from dark readers often contain thin light-on-dark text.
        # Restore space around tightly cropped letters before text detection.
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if image.ndim == 3 else image
        if float(np.median(gray)) < 128:
            gray = cv2.bitwise_not(gray)
        gray = cv2.normalize(gray, None, 0, 255, cv2.NORM_MINMAX)
        margin = min(20, max(8, gray.shape[0] // 5))
        gray = cv2.copyMakeBorder(gray, margin, margin, margin, margin, cv2.BORDER_CONSTANT, value=255)
        image = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    result, _ = engine(image)
    rows = result or []
    lines = [str(row[1]) for row in rows]
    if screen_text and image.shape[0] <= 160:
        lines = merge_screen_rows(rows)
    text = "\n".join(lines)
    print(json.dumps({"text": text[:18000], "truncated": len(text) > 18000,
                      "lines": len(lines)}, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=True), flush=True)
        sys.exit(1)
