#!/bin/sh
# Downloads MediaPipe (pose landmarker) for the posture lab page into $1
# (default: app/static/vendor/mediapipe). Pinned versions, checked by SHA-256.
# Not kept in git (~45 MB); the Docker build runs this script.
set -eu
OUT=${1:-app/static/vendor/mediapipe}
VER=1.2.3
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
curl -sSfLO "https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-$VER.tgz"
for m in lite full; do
  curl -sSfLo "pose_landmarker_$m.task" \
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_$m/float16/1/pose_landmarker_$m.task"
done
sha256sum -c - <<SUMS
469602650dab70256df387983ea44e85fa66020335bae85a54fa8fda062ca0a0  tasks-vision-$VER.tgz
59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a  pose_landmarker_lite.task
5134a3aad27a58b93da0088d431f366da362b44e3ccfbe3462b3827a839011b1  pose_landmarker_full.task
SUMS
tar xzf "tasks-vision-$VER.tgz"
cd - >/dev/null
rm -rf "$OUT"
mkdir -p "$OUT/wasm"
cp "$TMP/package/vision_bundle.mjs" "$OUT/"
cp "$TMP"/package/wasm/* "$OUT/wasm/"
cp "$TMP"/*.task "$OUT/"
echo "MediaPipe $VER in $OUT"
