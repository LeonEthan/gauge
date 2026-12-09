#!/usr/bin/env bash
set -euo pipefail

# Registers the Inkline Native Messaging Host (dev.inkline.agent) for
# Chrome, Chromium, Edge, Brave, Arc, and Firefox on macOS & Linux.

HOST_NAME="dev.inkline.agent"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
HOST_BIN="${ROOT_DIR}/dist/native-host/inkline-host"
EXTENSION_ID=""
FIREFOX_ID="inkline@open-translator.dev"

usage() {
  cat <<EOF
Usage: bash scripts/install-native-host.sh --extension-id <CHROME_EXTENSION_ID> [--firefox-id <ID>]
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --extension-id)
      EXTENSION_ID="${2:-}"
      shift 2
      ;;
    --firefox-id)
      FIREFOX_ID="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ ! -x "${HOST_BIN}" ]]; then
  echo "Building native host binary first..."
  (cd "${ROOT_DIR}" && npm run build:native-host)
fi

OS="$(uname -s)"
CHROMIUM_DIRS=()
FIREFOX_DIRS=()

if [[ "${OS}" == "Darwin" ]]; then
  CHROMIUM_DIRS=(
    "${HOME}/Library/Application Support/Google/Chrome/NativeMessagingHosts"
    "${HOME}/Library/Application Support/Chromium/NativeMessagingHosts"
    "${HOME}/Library/Application Support/Microsoft Edge/NativeMessagingHosts"
    "${HOME}/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
    "${HOME}/Library/Application Support/Arc/User Data/NativeMessagingHosts"
  )
  FIREFOX_DIRS=(
    "${HOME}/Library/Application Support/Mozilla/NativeMessagingHosts"
  )
else
  CHROMIUM_DIRS=(
    "${HOME}/.config/google-chrome/NativeMessagingHosts"
    "${HOME}/.config/chromium/NativeMessagingHosts"
    "${HOME}/.config/microsoft-edge/NativeMessagingHosts"
    "${HOME}/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  )
  FIREFOX_DIRS=(
    "${HOME}/.mozilla/native-messaging-hosts"
  )
fi

if [[ -n "${EXTENSION_ID}" ]]; then
  for dir in "${CHROMIUM_DIRS[@]}"; do
    mkdir -p "${dir}"
    cat > "${dir}/${HOST_NAME}.json" <<EOF
{
  "name": "${HOST_NAME}",
  "description": "Inkline Local CLI Agent Bridge",
  "path": "${HOST_BIN}",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://${EXTENSION_ID}/"
  ]
}
EOF
    echo "Registered Chromium manifest: ${dir}/${HOST_NAME}.json"
  done
else
  echo "Note: --extension-id not provided; skipping Chromium browsers (pass --extension-id <id> to register Chrome/Edge/Brave/Arc)."
fi

for dir in "${FIREFOX_DIRS[@]}"; do
  mkdir -p "${dir}"
  cat > "${dir}/${HOST_NAME}.json" <<EOF
{
  "name": "${HOST_NAME}",
  "description": "Inkline Local CLI Agent Bridge",
  "path": "${HOST_BIN}",
  "type": "stdio",
  "allowed_extensions": [
    "${FIREFOX_ID}"
  ]
}
EOF
  echo "Registered Firefox manifest: ${dir}/${HOST_NAME}.json"
done

echo "Inkline Native Messaging Host installation complete."
