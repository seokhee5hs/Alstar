#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data/studio-model
python3 -m venv data/studio-model/env
data/studio-model/env/bin/python -m pip install numpy==2.2.6 scipy==1.15.3 h5py==3.14.0 Pillow==12.2.0
tmp=$(mktemp data/studio-model/crepe.XXXXXX)
trap 'rm -f "$tmp" "$tmp.bz2"' EXIT
curl -fLsS --max-time 60 https://raw.githubusercontent.com/marl/crepe/models/model-tiny.h5.bz2 -o "$tmp.bz2"
bzip2 -dc "$tmp.bz2" > "$tmp"
printf '%s  %s\n' '409254d6a537cc432061112b7ec5f6fd283658f108fc2abc24db9c25858b42df' "$tmp" | sha256sum -c -
mv "$tmp" data/studio-model/model-tiny.h5
bash scripts/setup-generators.sh
