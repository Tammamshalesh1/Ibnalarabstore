#!/usr/bin/env bash
# CircleCI-only adapter: materialize the original signing keystore ephemerally,
# invoke the repository's pinned-fingerprint build verifier, then clean up.
set -Eeuo pipefail
set +x
umask 077

: "${YAAHLAN_CI_KEYSTORE_BASE64:?Missing protected CircleCI variable YAAHLAN_CI_KEYSTORE_BASE64}"
: "${YAAHLAN_CI_STORE_PASSWORD:?Missing protected CircleCI variable YAAHLAN_CI_STORE_PASSWORD}"
: "${YAAHLAN_CI_KEY_PASSWORD:?Missing protected CircleCI variable YAAHLAN_CI_KEY_PASSWORD}"

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/yaahlan-circleci-signing.XXXXXX")"
cleanup() {
  unset YAAHLAN_CI_KEYSTORE_BASE64 YAAHLAN_CI_STORE_PASSWORD YAAHLAN_CI_KEY_PASSWORD
  unset YAAHLAN_PRODUCTION_KEYSTORE YAAHLAN_PRODUCTION_STORE_PASSWORD
  unset YAAHLAN_PRODUCTION_KEY_PASSWORD YAAHLAN_PRODUCTION_KEY_ALIAS
  rm -f "$tmp_dir/yaahlan-production-release.jks"
  rmdir "$tmp_dir" 2>/dev/null || true
}
trap cleanup EXIT HUP INT TERM

printf '%s' "$YAAHLAN_CI_KEYSTORE_BASE64" | base64 --decode > "$tmp_dir/yaahlan-production-release.jks"
chmod 600 "$tmp_dir/yaahlan-production-release.jks"
test -s "$tmp_dir/yaahlan-production-release.jks"

export YAAHLAN_PRODUCTION_KEYSTORE="$tmp_dir/yaahlan-production-release.jks"
export YAAHLAN_PRODUCTION_KEY_ALIAS="ibnalarabstore-yaahlan-production"
export YAAHLAN_PRODUCTION_STORE_PASSWORD="$YAAHLAN_CI_STORE_PASSWORD"
export YAAHLAN_PRODUCTION_KEY_PASSWORD="$YAAHLAN_CI_KEY_PASSWORD"

bash scripts/build-verified-signed.sh
