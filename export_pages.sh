#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

echo "=== Building Password-Protected GitHub Pages Site ==="

# 1. Encrypt all saved assessments with AES-256-GCM into frontend/public/vault.enc.json
.venv/bin/python scripts/export_static.py "$@"

# 2. Build static React bundle into docs/ (configured for GitHub Pages)
VITE_STATIC_MODE=true npm --prefix frontend run build

# 3. Ensure GitHub Pages serves static assets without Jekyll interference
touch docs/.nojekyll

# 4. Clean temporary public copy (encrypted vault is already copied into docs/vault.enc.json)
rm -f frontend/public/vault.enc.json

echo ""
echo "Done! Your password-protected site is ready in ./docs/"
echo "Only AES-256-GCM ciphertext is stored in docs/vault.enc.json (plaintext data/ is gitignored)."
echo ""
echo "Next steps to publish on GitHub Pages:"
echo "  1. Create a GitHub repository (public or private)"
echo "  2. Run:"
echo "       git init"
echo "       git add ."
echo "       git commit -m 'Publish encrypted UWorld PDF assessment site'"
echo "       git branch -M main"
echo "       git remote add origin https://github.com/<YOUR_USERNAME>/<YOUR_REPO>.git"
echo "       git push -u origin main"
echo "  3. In GitHub: Repo Settings -> Pages -> Build and deployment -> Branch: main, Folder: /docs -> Save"
