#!/usr/bin/env python3
"""
Export all saved assessments into a single AES-256-GCM encrypted vault
(frontend/public/vault.enc.json) for password-protected GitHub Pages hosting.

Zero plaintext questions, choices, or images are written to the static build.
"""
from __future__ import annotations

import argparse
import base64
import getpass
import io
import json
import os
import sys
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from backend.storage import FileStorage

PBKDF2_ITERATIONS = 310_000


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


def encrypt_payload(payload_bytes: bytes, password: str) -> dict:
    salt = os.urandom(16)
    iv = os.urandom(12)
    kdf = PBKDF2HMAC(
        algorithm=hashes.SHA256(),
        length=32,
        salt=salt,
        iterations=PBKDF2_ITERATIONS,
    )
    key = kdf.derive(password.encode("utf-8"))
    aesgcm = AESGCM(key)
    ciphertext = aesgcm.encrypt(iv, payload_bytes, None)
    return {
        "v": 1,
        "kdf": "PBKDF2-SHA256",
        "iterations": PBKDF2_ITERATIONS,
        "salt": base64.b64encode(salt).decode("ascii"),
        "iv": base64.b64encode(iv).decode("ascii"),
        "ciphertext": base64.b64encode(ciphertext).decode("ascii"),
    }


def main():
    parser = argparse.ArgumentParser(description="Export encrypted vault for GitHub Pages.")
    parser.add_argument("--password", default=os.environ.get("SITE_PASSWORD", ""), help="Password to encrypt the vault.")
    parser.add_argument(
        "--output",
        default=str(PROJECT_ROOT / "frontend" / "public" / "vault.enc.json"),
        help="Output path for encrypted vault JSON.",
    )
    parser.add_argument(
        "--include-source-pages",
        action="store_true",
        default=True,
        help="Include compressed source PDF pages inside the encrypted vault (default: True).",
    )
    parser.add_argument(
        "--no-source-pages",
        action="store_false",
        dest="include_source_pages",
        help="Exclude full source PDF pages to minimize vault size.",
    )
    args = parser.parse_args()

    password = args.password
    if not password:
        password = getpass.getpass("Enter password for your GitHub Pages site: ").strip()
        if not password:
            print("Error: password cannot be empty.", file=sys.stderr)
            sys.exit(1)
        confirm = getpass.getpass("Confirm password: ").strip()
        if password != confirm:
            print("Error: passwords do not match.", file=sys.stderr)
            sys.exit(1)

    storage = FileStorage(PROJECT_ROOT / "data")
    metas = storage.list_assessments()
    if not metas:
        print("Warning: no assessments found in data/assessments/. Exporting empty vault.")

    exported_assessments = []
    for meta in metas:
        full = storage.get_assessment(meta.id)
        if not full:
            continue
        data = full.model_dump()

        # Inline all clinical figure images as high-res base64 data URIs
        for q in data.get("questions", []):
            for img in q.get("images", []):
                p = _resolve_media_path(img["url"], storage.media_dir)
                if p.exists():
                    img["url"] = _file_to_data_uri(p, max_width=1200, as_jpeg=True, quality=88)

        # Inline compressed source PDF pages (or omit if requested)
        if args.include_source_pages:
            inlined_pages = []
            for url in data.get("page_images", []):
                p = _resolve_media_path(url, storage.media_dir)
                if p.exists():
                    inlined_pages.append(_file_to_data_uri(p, max_width=1000, as_jpeg=True, quality=68))
                else:
                    inlined_pages.append("")
            data["page_images"] = inlined_pages
        else:
            data["page_images"] = []

        exported_assessments.append(data)

    raw_json = json.dumps({"assessments": exported_assessments}, ensure_ascii=False).encode("utf-8")
    vault = encrypt_payload(raw_json, password)

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(vault), encoding="utf-8")

    size_mb = out_path.stat().st_size / (1024 * 1024)
    print(
        f"Encrypted {len(exported_assessments)} assessment(s) with AES-256-GCM -> {out_path} ({size_mb:.2f} MB)"
    )


if __name__ == "__main__":
    main()
