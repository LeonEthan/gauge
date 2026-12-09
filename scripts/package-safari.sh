#!/usr/bin/env bash
set -euo pipefail

# Packages the built .output/safari-mv3 Web Extension into a macOS + iOS Xcode project
# using Apple's official xcrun safari-web-extension-converter.

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SAFARI_DIST="${ROOT_DIR}/.output/safari-mv3"
OUT_XCODE="${ROOT_DIR}/xcode-safari"
BUNDLE_ID="${INKLINE_BUNDLE_ID:-dev.inkline.translator}"

if [[ ! -d "${SAFARI_DIST}" ]]; then
  echo "Building safari-mv3 first..."
  (cd "${ROOT_DIR}" && npm run icons && npm run build:safari)
fi

if ! command -v xcrun >/dev/null 2>&1; then
  echo "Error: xcrun is required (install Xcode on macOS)." >&2
  exit 1
fi

echo "Converting ${SAFARI_DIST} into macOS + iOS Safari Web Extension project at ${OUT_XCODE}..."
xcrun safari-web-extension-converter "${SAFARI_DIST}" \
  --project-location "${OUT_XCODE}" \
  --app-name "Inkline" \
  --bundle-identifier "${BUNDLE_ID}" \
  --swift \
  --no-open \
  --force

echo "Done! Open ${OUT_XCODE}/Inkline/Inkline.xcodeproj in Xcode to sign and run on macOS or iOS."
