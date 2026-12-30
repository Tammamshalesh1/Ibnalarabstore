#!/usr/bin/env bash
# Run from any authorized Linux build shell. Secrets are prompted locally and
# are never written to disk, printed, or committed.
set -Eeuo pipefail
set +x

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

readonly SIGNING_ALIAS="ibnalarabstore-yaahlan-production"
readonly SIGNING_SHA256_HEX="46620ef14e3786fd0c944ebad8412d7d1f45eb04ab4e710330d4ba2e9cb4db9e"
readonly DEFAULT_KEYSTORE="/tmp/yaahlan-signing/yaahlan-production-release.jks"

cleanup() {
  unset YAAHLAN_PRODUCTION_KEYSTORE
  unset YAAHLAN_PRODUCTION_STORE_PASSWORD
  unset YAAHLAN_PRODUCTION_KEY_ALIAS
  unset YAAHLAN_PRODUCTION_KEY_PASSWORD
}
trap cleanup EXIT

if [[ -z "${YAAHLAN_PRODUCTION_KEYSTORE:-}" ]]; then
  read -r -p "Original keystore path [${DEFAULT_KEYSTORE}]: " entered_path
  YAAHLAN_PRODUCTION_KEYSTORE="${entered_path:-$DEFAULT_KEYSTORE}"
fi
if [[ ! -f "$YAAHLAN_PRODUCTION_KEYSTORE" ]]; then
  printf 'ERROR: Original keystore not found: %s\n' "$YAAHLAN_PRODUCTION_KEYSTORE" >&2
  exit 1
fi

if [[ -z "${YAAHLAN_PRODUCTION_KEY_ALIAS:-}" ]]; then
  read -r -p "Original key alias [${SIGNING_ALIAS}]: " entered_alias
  YAAHLAN_PRODUCTION_KEY_ALIAS="${entered_alias:-$SIGNING_ALIAS}"
fi
if [[ "$YAAHLAN_PRODUCTION_KEY_ALIAS" != "$SIGNING_ALIAS" ]]; then
  printf 'ERROR: Refusing a non-original signing alias.\n' >&2
  exit 1
fi

if [[ -z "${YAAHLAN_PRODUCTION_STORE_PASSWORD:-}" ]]; then
  read -r -s -p "Original keystore password: " YAAHLAN_PRODUCTION_STORE_PASSWORD
  printf '\n'
fi
if [[ -z "${YAAHLAN_PRODUCTION_KEY_PASSWORD:-}" ]]; then
  read -r -s -p "Original private-key password: " YAAHLAN_PRODUCTION_KEY_PASSWORD
  printf '\n'
fi

export YAAHLAN_PRODUCTION_KEYSTORE
export YAAHLAN_PRODUCTION_KEY_ALIAS
export YAAHLAN_PRODUCTION_STORE_PASSWORD
export YAAHLAN_PRODUCTION_KEY_PASSWORD

if [[ ! -f ./gradlew ]]; then
  printf 'ERROR: Gradle wrapper is missing.\n' >&2
  exit 1
fi
gradle() {
  if [[ -x ./gradlew ]]; then
    ./gradlew "$@"
  else
    bash ./gradlew "$@"
  fi
}
if ! command -v java >/dev/null 2>&1; then
  printf 'ERROR: Java is required.\n' >&2
  exit 1
fi
if ! command -v jarsigner >/dev/null 2>&1 || ! command -v keytool >/dev/null 2>&1; then
  printf 'ERROR: JDK tools jarsigner and keytool are required.\n' >&2
  exit 1
fi

SDK_ROOT="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
APKSIGNER="$(command -v apksigner || true)"
if [[ -z "$APKSIGNER" && -n "$SDK_ROOT" && -d "$SDK_ROOT/build-tools" ]]; then
  APKSIGNER="$(find "$SDK_ROOT/build-tools" -type f -name apksigner -print 2>/dev/null | sort -V | tail -n 1)"
fi
if [[ -z "$APKSIGNER" || ! -x "$APKSIGNER" ]]; then
  printf 'ERROR: Android SDK Build Tools apksigner is required.\n' >&2
  exit 1
fi

printf '\n[1/4] Verify original signing identity and private key...\n'
gradle --no-daemon :app:verifyOriginalAppSigning

printf '\n[2/4] Run unit tests...\n'
gradle --no-daemon :app:testDebugUnitTest

printf '\n[3/4] Build signed Debug APK, Release APK and Release AAB...\n'
gradle --no-daemon :app:assembleDebug :app:assembleRelease :app:bundleRelease

verify_apk() {
  local apk="$1"
  [[ -f "$apk" ]] || { printf 'ERROR: Expected APK not found: %s\n' "$apk" >&2; return 1; }
  local output actual
  output="$("$APKSIGNER" verify --print-certs "$apk")"
  actual="$(printf '%s\n' "$output" | awk 'tolower($0) ~ /certificate sha-256 digest/ { line=$0; sub(/^.*[Cc][Ee][Rr][Tt][Ii][Ff][Ii][Cc][Aa][Tt][Ee][[:space:]]+[Ss][Hh][Aa]-256 digest:[[:space:]]*/, "", line); gsub(/[^[:xdigit:]]/, "", line); if (length(line) == 64) print tolower(line); exit }')"
  if [[ -z "$actual" ]]; then
    printf 'ERROR: Could not extract APK signer SHA-256 fingerprint: %s\\n' "$apk" >&2
    printf 'apksigner certificate summary follows (fingerprints only):\\n%s\\n' "$output" >&2
    return 1
  fi
  if [[ "$actual" != "$SIGNING_SHA256_HEX" ]]; then
    printf 'ERROR: APK signer fingerprint mismatch: %s\\n' "$apk" >&2
    printf 'Expected SHA-256: %s\\nActual SHA-256:   %s\\n' "$SIGNING_SHA256_HEX" "$actual" >&2
    return 1
  fi
  printf 'PASS: %s uses the original certificate.\n' "$apk"
}

verify_aab() {
  local aab="$1"
  [[ -f "$aab" ]] || { printf 'ERROR: Expected AAB not found: %s\n' "$aab" >&2; return 1; }
  jarsigner -verify "$aab" >/dev/null
  local output actual
  output="$(keytool -printcert -jarfile "$aab")"
  actual="$(printf '%s\n' "$output" | awk -F': ' 'tolower($1) ~ /sha256/ {gsub(/:/, "", $2); print tolower($2); exit}')"
  if [[ "$actual" != "$SIGNING_SHA256_HEX" ]]; then
    printf 'ERROR: AAB signer fingerprint mismatch: %s\n' "$aab" >&2
    return 1
  fi
  printf 'PASS: %s uses the original certificate.\n' "$aab"
}

printf '\n[4/4] Verify every produced artifact signature...\n'
verify_apk "app/build/outputs/apk/debug/app-debug.apk"
verify_apk "app/build/outputs/apk/release/app-release.apk"
verify_aab "app/build/outputs/bundle/release/app-release.aab"

printf '\nSUCCESS: tests passed and all requested artifacts match the pinned original certificate.\n'
printf 'No APK was installed and no real top-up was performed.\n'
