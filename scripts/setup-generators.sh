#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
model_dir=data/studio-model
mkdir -p "$model_dir/magenta"
temp=$(mktemp -d "$model_dir/install.XXXXXX")
trap 'rm -rf "$temp"' EXIT

download() {
  local url=$1 checksum=$2 target=$3
  if [ -f "$target" ] && printf '%s  %s\n' "$checksum" "$target" | sha256sum --status -c -; then return; fi
  curl -fLsS --retry 2 --max-time 300 "$url" -o "$temp/download"
  printf '%s  %s\n' "$checksum" "$temp/download" | sha256sum -c -
  chmod 0644 "$temp/download"
  mv "$temp/download" "$target"
}

magenta=https://storage.googleapis.com/magentadata/js/checkpoints/music_rnn/basic_rnn
download "$magenta/weights_manifest.json" cb91dce0a07cf2d735e20d2d776fa3449de19e33dd1a2a498c74f4bb8fb61470 "$model_dir/magenta/weights_manifest.json"
download "$magenta/group1-shard1of4" f4b8281261c2914f549fbe9ff5ad46e6c007a5d05f6438dc7ba120734243126e "$model_dir/magenta/group1-shard1of4"
download "$magenta/group1-shard2of4" d12d50840e8e34110b700681b0f7d0a2c96985307b0366b5ac60b73d571c41a1 "$model_dir/magenta/group1-shard2of4"
download "$magenta/group1-shard3of4" f40e868468254c659f7cf5300cadbe3dfb061fc5c3724a2ddd9bd490831d73a8 "$model_dir/magenta/group1-shard3of4"
download "$magenta/group1-shard4of4" 2e5b152a75bc30ba0e4d38175ab307568265f1862e0cdad70d2b9eab521f4281 "$model_dir/magenta/group1-shard4of4"
