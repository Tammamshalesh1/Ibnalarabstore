#!/usr/bin/env bash
set -euo pipefail
set +x

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Vercel Preview build receives secrets only for this dedicated release branch.
# The keystore value may be an existing file path or a base64-encoded JKS.
KEYSTORE_VALUE="${YAAHLAN_PRODUCTION_KEYSTORE:-}"
if [[ -z "$KEYSTORE_VALUE" ]]; then
  echo "Missing YAAHLAN_PRODUCTION_KEYSTORE; release build blocked."
  exit 1
fi

SIGNING_DIR="/tmp/yaahlan-signing"
mkdir -p "$SIGNING_DIR"
chmod 700 "$SIGNING_DIR"
if [[ -f "$KEYSTORE_VALUE" ]]; then
  export YAAHLAN_PRODUCTION_KEYSTORE="$KEYSTORE_VALUE"
else
  KEYSTORE_DATA="$(printf '%s' "$KEYSTORE_VALUE" | tr -d '[:space:]')"
  if [[ "$KEYSTORE_DATA" == base64:* ]]; then
    KEYSTORE_DATA="${KEYSTORE_DATA#base64:}"
  fi
  if [[ "$KEYSTORE_DATA" =~ ^[A-Za-z0-9+/]+={0,2}$ ]]; then
    umask 077
    printf '%s' "$KEYSTORE_DATA" | base64 --decode > "$SIGNING_DIR/yaahlan-production-release.jks"
    chmod 600 "$SIGNING_DIR/yaahlan-production-release.jks"
    export YAAHLAN_PRODUCTION_KEYSTORE="$SIGNING_DIR/yaahlan-production-release.jks"
  else
    echo "YAAHLAN_PRODUCTION_KEYSTORE is neither an accessible file path nor base64 JKS; release build blocked."
    exit 1
  fi
fi

# Use the required Java 17 toolchain without changing the project runtime.
if ! command -v java >/dev/null 2>&1 || ! java -version 2>&1 | grep -q 'version "17\.'; then
  JDK_DIR="/tmp/yaahlan-jdk17"
  mkdir -p "$JDK_DIR"
  curl -fsSL "https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse" -o /tmp/yaahlan-jdk17.tar.gz
  tar -xzf /tmp/yaahlan-jdk17.tar.gz -C "$JDK_DIR" --strip-components=1
  export JAVA_HOME="$JDK_DIR"
  export PATH="$JAVA_HOME/bin:$PATH"
fi

export ANDROID_HOME="/tmp/yaahlan-android-sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
SDKMANAGER="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
if [[ ! -x "$SDKMANAGER" ]]; then
  mkdir -p "$ANDROID_HOME/cmdline-tools" /tmp/yaahlan-cmdline-tools
  curl -fsSL "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip" -o /tmp/yaahlan-cmdline-tools.zip
  unzip -q /tmp/yaahlan-cmdline-tools.zip -d /tmp/yaahlan-cmdline-tools
  mv /tmp/yaahlan-cmdline-tools/cmdline-tools "$ANDROID_HOME/cmdline-tools/latest"
fi

yes | "$SDKMANAGER" --sdk_root="$ANDROID_HOME" --licenses >/dev/null
"$SDKMANAGER" --sdk_root="$ANDROID_HOME" "platform-tools" "platforms;android-35" "build-tools;35.0.0" >/dev/null

./gradlew --no-daemon :app:assembleRelease

APK="$ROOT/app/build/outputs/apk/release/app-release.apk"
if [[ ! -s "$APK" ]]; then
  echo "Release APK was not produced; refusing deployment."
  exit 1
fi

APKSIGNER="$ANDROID_HOME/build-tools/35.0.0/apksigner"
"$APKSIGNER" verify --verbose --print-certs "$APK" > /tmp/yaahlan-apksigner-verification.txt
EXPECTED="46620EF14E3786FD0C944EBAD8412D7D1F45EB04AB4E710330D4BA2E9CB4DB9E"
ACTUAL="$(awk -F': ' '/Signer #1 certificate SHA-256 digest:/ {print toupper($2); exit}' /tmp/yaahlan-apksigner-verification.txt | tr -d ':')"
if [[ "$ACTUAL" != "$EXPECTED" ]]; then
  echo "Release APK certificate fingerprint mismatch; refusing deployment."
  exit 1
fi

echo "Verified release APK signature against the official certificate."
sha256sum "$APK"
ls -lh "$APK"
