"""
Inline an assessment's figures and source pages as compressed data URIs.

Shared by scripts/export_static.py and the in-browser PDF importer
(frontend/src/pdfWorker.js), so both produce the same self-contained format.
"""
from __future__ import annotations

import base64
import io
from pathlib import Path

from PIL import Image


def _file_to_data_uri(path: Path, max_width: int | None = None, as_jpeg: bool = False, quality: int = 72) -> str:
    if not path.exists():
        return ""
    if not max_width and not as_jpeg:
        ext = path.suffix.lower().lstrip(".")
        mime = "image/jpeg" if ext in ("jpg", "jpeg") else "image/png"
        b64 = base64.b64encode(path.read_bytes()).decode("ascii")
        return f"data:{mime};base64,{b64}"

    with Image.open(path) as img:
        if img.mode in ("RGBA", "P") and as_jpeg:
            img = img.convert("RGB")
        if max_width and img.width > max_width:
            ratio = max_width / float(img.width)
            new_h = max(1, int(img.height * ratio))
            img = img.resize((max_width, new_h), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        if as_jpeg:
            img.save(buf, format="JPEG", quality=quality, optimize=True)
            mime = "image/jpeg"
        else:
            img.save(buf, format="PNG", optimize=True)
            mime = "image/png"
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return f"data:{mime};base64,{b64}"


def _resolve_media_path(url: str, media_dir: Path) -> Path:
    # url is like "/media/<assessment_id>/figures/img.png"
    rel = url.lstrip("/")
    if rel.startswith("media/"):
        rel = rel[len("media/") :]
    return media_dir / rel


def inline_media(data: dict, media_dir: Path, include_source_pages: bool = True) -> dict:
    """Replace media URLs in a dumped Assessment with data URIs, in place."""
    for q in data.get("questions", []):
        for img in q.get("images", []):
            p = _resolve_media_path(img["url"], media_dir)
            if p.exists():
                img["url"] = _file_to_data_uri(p, max_width=1200, as_jpeg=True, quality=88)

    if include_source_pages:
        # Missing pages stay as "" so page numbers keep lining up
        data["page_images"] = [
            _file_to_data_uri(_resolve_media_path(url, media_dir), max_width=1000, as_jpeg=True, quality=68)
            for url in data.get("page_images", [])
        ]
    else:
        data["page_images"] = []
    return data
