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
import json
import os
import sys
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from backend.static_media import inline_media
from backend.storage import FileStorage

PBKDF2_ITERATIONS = 310_000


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

        inline_media(data, storage.media_dir, include_source_pages=args.include_source_pages)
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
