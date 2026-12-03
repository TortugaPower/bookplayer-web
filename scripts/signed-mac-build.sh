#!/bin/zsh
# Signed + notarized universal macOS build (run from anywhere in the repo).
# Reads .env.production (gitignored): APPLE_CERTIFICATE_PATH (the .p12 file) or APPLE_CERTIFICATE
# (base64), APPLE_SIGNING_IDENTITY, APPLE_ID, APPLE_TEAM_ID and, optionally, APPLE_PASSWORD.
# Any password not set there is asked for in a hidden macOS dialog and lives only in this process.
set -euo pipefail
setopt extendedglob
cd "${0:A:h}/.."

# KEY=value lines with optional surrounding quotes; values are taken literally, never evaluated.
if [[ -f .env.production ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ '^(APPLE_[A-Z_]+)=(.*)$' ]] || continue
    key=$match[1]
    val=${${match[2]##[[:space:]]#}%%[[:space:]]#}
    if [[ ${#val} -ge 2 && ( ( $val[1] == '"' && $val[-1] == '"' ) || ( $val[1] == "'" && $val[-1] == "'" ) ) ]]; then
      val=$val[2,-2]
    fi
    [[ -n "$val" ]] && typeset -g "$key=$val"
  done < .env.production
fi

ask() {
  osascript -e "text returned of (display dialog \"$1\" default answer \"\" with hidden answer with title \"BookPlayer signing\")"
}

missing=()
for v in APPLE_SIGNING_IDENTITY APPLE_ID APPLE_TEAM_ID; do
  [[ -n "${(P)v:-}" ]] || missing+=$v
done
if [[ -z "${APPLE_CERTIFICATE:-}" && -z "${APPLE_CERTIFICATE_PATH:-}" ]]; then
  missing+=APPLE_CERTIFICATE_PATH
fi
if (( ${#missing} )); then
  echo "Missing in .env.production: ${missing[*]}" >&2
  exit 1
fi

if [[ -z "${APPLE_CERTIFICATE:-}" ]]; then
  APPLE_CERTIFICATE="$(base64 -i "${~APPLE_CERTIFICATE_PATH}")"
fi
[[ -n "${APPLE_CERTIFICATE_PASSWORD:-}" ]] || APPLE_CERTIFICATE_PASSWORD="$(ask 'Password for the .p12 certificate')"
[[ -n "${APPLE_PASSWORD:-}" ]] || APPLE_PASSWORD="$(ask "App-specific password for $APPLE_ID")"
export APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_PASSWORD \
  APPLE_SIGNING_IDENTITY APPLE_ID APPLE_TEAM_ID

rustup target list --installed | grep -q x86_64-apple-darwin || rustup target add x86_64-apple-darwin

npx tauri build --target universal-apple-darwin

b=src-tauri/target/universal-apple-darwin/release/bundle
echo "--- verification"
codesign -dv --verbose=2 "$b/macos/BookPlayer.app" 2>&1 | grep -E '^(Authority|TeamIdentifier)='
spctl -a -vvv -t exec "$b/macos/BookPlayer.app" 2>&1
xcrun stapler validate "$b/macos/BookPlayer.app"   # the ticket is on the app; the dmg itself isn't notarized
ls -lh "$b"/dmg/*.dmg
