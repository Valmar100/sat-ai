#!/usr/bin/env bash
# Adds the interactive preview and its video to a GitHub Pages folder that already holds streets/.
set -euo pipefail
out="$1"
cp site/index.html "$out/index.html"
cp server/public/demo.mp4 server/public/demo-poster.jpg server/public/privacy.html "$out/"
touch "$out/.nojekyll"
du -sh "$out"
