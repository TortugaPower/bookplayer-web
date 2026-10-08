#!/usr/bin/env bash
# Build the web app and upload it to the bucket behind web.bookplayer.app.
#
# Cache headers are what make a deploy go live without a CloudFront invalidation:
# hashed files under _app/immutable/ are cached for a year, everything else is
# no-cache, so CloudFront and browsers revalidate it on every request.
#
# Old hashed files are never deleted: a tab still running the previous build
# keeps loading its chunks until it picks up the new version.
#
# Usage: npm run deploy:web            (AWS_PROFILE / BUCKET override the defaults)
#        DRY_RUN=1 npm run deploy:web  (print the uploads, change nothing)
set -euo pipefail

BUCKET="${BUCKET:-bookplayer-web-app}"
DRY="${DRY_RUN:+--dryrun}"
cd "$(dirname "$0")/.."

# A build made under `tauri build` has no CSP and must never reach the website.
if [[ -n "${TAURI_ENV_PLATFORM:-}" ]]; then
	echo "TAURI_ENV_PLATFORM is set; run this outside a Tauri build." >&2
	exit 1
fi

aws sts get-caller-identity --query Arn --output text
npm run build

# service-worker.js retires the old web app's worker for returning visitors.
# Without it they stay on the old app's cached copy.
test -f build/service-worker.js || {
	echo "build/service-worker.js is missing (static/service-worker.js)." >&2
	exit 1
}
# The script CSP lives in index.html (kit `csp` in vite.config.ts), not in CloudFront.
grep -q 'http-equiv="content-security-policy"' build/index.html || {
	echo "build/index.html has no CSP meta tag." >&2
	exit 1
}

# 1. Hashed files first, so the new index.html never points at a chunk that isn't there yet.
aws s3 sync build/_app/immutable "s3://$BUCKET/_app/immutable" $DRY --size-only \
	--cache-control 'public,max-age=31536000,immutable'

# 2. Everything else, revalidated on every request.
aws s3 cp build "s3://$BUCKET" $DRY --recursive --cache-control no-cache \
	--exclude '_app/immutable/*' --exclude index.html --exclude _app/version.json \
	--exclude manifest.webmanifest
aws s3 cp build/manifest.webmanifest "s3://$BUCKET/manifest.webmanifest" $DRY \
	--cache-control no-cache --content-type application/manifest+json

# 3. The entry page, then version.json, which tells open tabs a new build is out.
aws s3 cp build/index.html "s3://$BUCKET/index.html" $DRY --cache-control no-cache
aws s3 cp build/_app/version.json "s3://$BUCKET/_app/version.json" $DRY --cache-control no-cache
