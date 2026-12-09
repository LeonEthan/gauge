#!/usr/bin/env bash
set -euo pipefail

# Registers the Gauge Native Messaging Host (dev.gauge.agent) for
# Chrome, Chromium, Edge, Brave, Arc, and Firefox on macOS & Linux.

HOST_NAME="dev.gauge.agent"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
HOST_BIN="${ROOT_DIR}/dist/native-host/gauge-host"
LAUNCHER_BIN="${ROOT_DIR}/dist/native-host/gauge-host-launcher.sh"
EXTENSION_ID=""
FIREFOX_ID="gauge@open-translator.dev"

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

# Resolve an absolute Node.js binary path so GUI browsers with minimal PATH can launch reliably
NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    if [[ -x "${candidate}" ]]; then
      NODE_BIN="${candidate}"
      break
    fi
  done
fi
if [[ -z "${NODE_BIN}" || ! -x "${NODE_BIN}" ]]; then
  echo "Error: Node.js executable not found on PATH." >&2
  exit 1
fi

if [[ ! -x "${HOST_BIN}" ]]; then
  echo "Building native host binary first..."
  (cd "${ROOT_DIR}" && npm run build:native-host)
fi

# Create a pinned absolute-Node launcher wrapper and smoke-test it before registering manifests
cat > "${LAUNCHER_BIN}" <<EOF
#!/bin/sh
exec "${NODE_BIN}" "${HOST_BIN}" "\$@"
EOF
chmod 755 "${LAUNCHER_BIN}"

VERSION_OUT="$("${LAUNCHER_BIN}" --version)"
echo "Verified native host launcher: ${VERSION_OUT}"

write_manifest() {
  local target_file="$1"
  local mode="$2"
  local allowed="$3"
  "${NODE_BIN}" -e '
    const fs = require("node:fs");
    const [target, hostName, launcherPath, mode, allowed] = process.argv.slice(1);
    const manifest = {
      name: hostName,
      description: "Gauge Local CLI Agent Bridge",
      path: launcherPath,
      type: "stdio",
    };
    if (mode === "chromium") {
      manifest.allowed_origins = [`chrome-extension://${allowed}/`];
    } else {
      manifest.allowed_extensions = [allowed];
    }
    fs.writeFileSync(target, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  ' "${target_file}" "${HOST_NAME}" "${LAUNCHER_BIN}" "${mode}" "${allowed}"
}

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
    write_manifest "${dir}/${HOST_NAME}.json" "chromium" "${EXTENSION_ID}"
    echo "Registered Chromium manifest: ${dir}/${HOST_NAME}.json"
  done
else
  echo "Note: --extension-id not provided; skipping Chromium browsers (pass --extension-id <id> to register Chrome/Edge/Brave/Arc)."
fi

for dir in "${FIREFOX_DIRS[@]}"; do
  mkdir -p "${dir}"
  write_manifest "${dir}/${HOST_NAME}.json" "firefox" "${FIREFOX_ID}"
  echo "Registered Firefox manifest: ${dir}/${HOST_NAME}.json"
done

echo "Gauge Native Messaging Host installation complete."
