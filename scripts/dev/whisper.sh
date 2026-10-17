#!/usr/bin/env bash
# Voice notes in local development (ADR-0014 as built): fetches the whisper.cpp model the box agent
# uses and checks that whisper-cli and ffmpeg are installed. Without them the stack still runs, and
# voice notes get a dev-only "transcription isn't set up here" reply.
#   scripts/dev/whisper.sh            # the multilingual `small` model (466 MiB), as in the box image
#   scripts/dev/whisper.sh base       # the `base` fallback (142 MiB)
# Then add to .dev/env.sh (or export before starting a box agent by hand):
#   export WHISPER_MODEL=<printed path>
# Models: https://huggingface.co/ggerganov/whisper.cpp (MIT), checked against the SHA-256 below,
# the same pins as apps/box/Dockerfile and apps/box/deploy/boat/bootstrap.sh.
set -euo pipefail

model="${1:-small}"
case "$model" in
  small) sha256=1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b ;;
  base) sha256=60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe ;;
  *) echo "usage: $0 [small|base]" >&2; exit 2 ;;
esac
dir="${WHISPER_MODEL_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/otie/whisper}"
file="$dir/ggml-$model.bin"
url="https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$model.bin"

sha() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

mkdir -p "$dir"
if [ -f "$file" ] && [ "$(sha "$file")" = "$sha256" ]; then
  echo "model already here: $file"
else
  tmp="$file.part"
  echo "downloading ggml-$model.bin to $dir …"
  curl -fL --retry 3 --progress-bar -o "$tmp" "$url"
  got=$(sha "$tmp")
  if [ "$got" != "$sha256" ]; then
    rm -f "$tmp"
    echo "checksum mismatch for ggml-$model.bin (got $got); nothing kept" >&2
    exit 1
  fi
  mv "$tmp" "$file"
  echo "model ready: $file"
fi

missing=0
for bin in whisper-cli ffmpeg; do
  command -v "$bin" >/dev/null || { echo "missing: $bin" >&2; missing=1; }
done
if [ "$missing" = 1 ]; then
  echo "install them: brew install whisper-cpp ffmpeg (macOS) or apt-get install ffmpeg and build whisper.cpp (Linux)" >&2
  exit 1
fi
echo "whisper-cli $(whisper-cli --version 2>&1 | head -1 || true)"
echo "Set WHISPER_MODEL=$file for the box agents (scripts/dev/up.sh adds it to .dev/env.sh when it exists)."
