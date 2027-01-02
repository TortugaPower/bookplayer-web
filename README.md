# BookPlayer for the web and desktop

The browser and desktop client for [BookPlayer](https://github.com/TortugaPower/BookPlayer). It talks to the same backend as the iOS and Android apps and is built to be a first-class sync peer: same entity fields, same API payloads, same defaults and thresholds.

The previous SvelteKit prototype lives in `legacy/` for reference only.

## Stack

- Svelte 5 with SvelteKit 2, built as a single-page app with the static adapter.
- Tauri 2 wraps the same build into a desktop app (`src-tauri/`).
- Local persistence behind two small interfaces (`src/lib/core/storage`):
  - `Store` for rows (library items, chapters, bookmarks, outbox, account, settings): IndexedDB in the browser, SQLite through `tauri-plugin-sql` on desktop.
  - `FileStore` for audio, keyed by the item's uuid so moves and renames never touch the bytes (`src/lib/core/library/audio.ts`): the Origin Private File System in the browser, the app data directory served through Tauri's asset protocol on desktop.
  - Artwork blobs go to IndexedDB in the browser and to `<AppData>/artworks/` on desktop.
- Localization with Paraglide (`messages/*.json`).

## Layout

```
src/lib/core/       framework-agnostic core: types, api client, db, settings,
                    auth (passkeys, Google, tier), library (repository, import,
                    metadata), sync (outbox, engine), player (timeline, engine),
                    storage (OPFS)
src/lib/state/      Svelte rune stores over the core
src/lib/components/ UI components
src/routes/         pages: login, library, settings, account
messages/           string tables
src-tauri/          Tauri desktop shell
```

Everything under `src/lib/core` has no Svelte imports and is unit-testable in isolation.

## Develop

Requires Node 22 or newer (`.nvmrc` pins 24).

```bash
cp .env.example .env     # fill in the Google client id and RevenueCat key if you have them
npm install
npm run dev              # http://localhost:6767
```

Checks:

```bash
npm run check            # svelte-check
npm run lint             # prettier + eslint
npx vitest run           # unit tests
npx playwright test      # end-to-end (needs: npx playwright install chromium)
npm run build            # static build into build/
```

## Deploy (web)

```bash
DRY_RUN=1 npm run deploy:web   # build, then list what would upload
npm run deploy:web             # build and upload to s3://bookplayer-web-app
```

Uses your AWS credentials (`AWS_PROFILE`); `BUCKET` overrides the bucket. The build reads the same `.env` / `.env.production` as `npm run build`. Hashed files under `_app/immutable/` are uploaded with a one-year immutable cache and everything else with `no-cache`, so a deploy is live as soon as it finishes, with no CloudFront invalidation. Old hashed files stay in the bucket so tabs still on the previous build keep working. See `infra/deploy-web.sh`.

## PR review

Every pull request to `main` gets an advisory Claude review (`.github/workflows/claude-review.yml`; skips drafts, forks and Dependabot): inline comments plus one summary, never a blocked merge. The rubric is `.github/claude/review-guide.md` — update it in the same PR that changes a rule it describes. Its secrets, `ANTHROPIC_API_KEY` and the optional `REVIEW_RESOLVE_TOKEN`, live in the `reviewer` environment, whose deployment-branch policy is `main` only, so pull request code never runs with them. `.github/claude/reviewer/README.md` documents the harness, its settings and a local dry run.

## Desktop (Tauri)

Install the Rust toolchain from https://rustup.rs, then:

```bash
npm run tauri:dev        # runs vite dev and opens the desktop window
npm run tauri:build      # produces installers under src-tauri/target/release/bundle
```

`src-tauri/tauri.conf.json` points the shell at the SvelteKit build output, so the desktop app and the website ship the same code. The shell registers `tauri-plugin-sql` (SQLite) and `tauri-plugin-fs`, and enables the asset protocol for `$APPDATA/processed/**` and `$APPDATA/artworks/**`; the capability file grants only those paths. Desktop storage is chosen at runtime when the app detects the Tauri bridge, so nothing about the web build changes.

The SQLite and filesystem paths are not exercised by the automated tests, which run in Chromium; verify them with `npm run tauri:dev` after installing Rust.

### Signing in on desktop

Apple, Google and passkeys only work on a registered HTTPS domain, which a packaged Tauri app is not. The desktop login therefore opens the hosted web app (`PUBLIC_WEB_APP_URL`) in the system browser with `/login?desktop=1&state=<nonce>`. After signing in there, the page returns the session through `bookplayer://auth?...`; the app accepts it only when `state` matches the nonce it issued (`src/lib/core/auth/handoff.ts`).

- On macOS the `bookplayer://` scheme is registered by the app bundle, so test the full flow with a built app (`npm run tauri:app`, then open `src-tauri/target/debug/bundle/macos/BookPlayer.app`), not `tauri dev`. That script skips the `.dmg`, whose packaging step asks for Finder automation permission. Windows and Linux register it at runtime.
- The desktop app sends API, upload and RevenueCat requests through Tauri's HTTP plugin (`src/lib/core/net.ts`), so servers need no CORS rule for its origin. Our file storage does need one that allows any origin: the player asks for cloud books the way a web page does, or Web Audio (the volume boost) would play them as silence. A relative `PUBLIC_API_BASE_URL` such as `/api/v1` resolves against `PUBLIC_WEB_APP_URL` there, which only works when that is a dev server proxying `/api`: the hosted web app has no `/api` proxy, so release builds use the full API URL.
- The link currently carries the API token. Once the backend has a one-time code exchange, only `buildHandoffUrl` and the desktop listener change.

### Releasing

Pushing a `v*` tag deploys the web app (`.github/workflows/deploy.yml`) and publishes the desktop apps, then sends the Windows one to the Microsoft Store (`desktop-release.yml`, `store-package.yml`). Merging to `main` releases nothing.

Before tagging, set the version in `package.json`, `package-lock.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`, and write the Store's "What's new" in `distribution/whatsnew/<version>.txt`, e.g. `0.2.12.txt`: plain text, up to 1,500 characters. Without that file the Store says "Improvements and fixes".

## Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

Windows releases are built by GitHub Actions (`.github/workflows/desktop-release.yml`) from a version tag in this repository, and only those builds are signed. Every signing request is approved by hand.

### Team roles

- **Committers and reviewers:** members of the TortugaPower organization with write access to this repository. Changes from [other contributors](https://github.com/TortugaPower/bookplayer-web/graphs/contributors) are reviewed before they're merged.
- **Approvers:** [@pichfl](https://github.com/pichfl), [@GianniCarlo](https://github.com/GianniCarlo), [@Hirobreak](https://github.com/Hirobreak)

All of them use two-factor authentication on GitHub and SignPath.

### Privacy policy

This program does not send any information to other networked systems unless the person using it asks it to, except for these:

- **Fonts:** every launch loads the Inter typeface from Google Fonts (`fonts.googleapis.com` and `fonts.gstatic.com`).
- **Update checks:** the desktop app checks `download.bookplayer.app` for new versions.
- **Sign-in page:** opening it loads Google's and Apple's sign-in scripts (`accounts.google.com`, `appleid.cdn-apple.com`), before you pick a sign-in method.
- **Tip Jar page:** opening it fetches the BookPlayer contributors from `api.github.com`, their avatars from `github.com` and `avatars.githubusercontent.com`, and the tip prices from RevenueCat (`api.revenuecat.com`), even when you're signed out.
- **Upgrade dialog:** opening it fetches the subscription plans from RevenueCat (`api.revenuecat.com`), even when you're signed out.
- **BookPlayer account:** when you sign in, your library, progress and bookmarks sync with `api.bookplayer.app`. Sign-in goes through Google, Apple or a passkey, and subscriptions through RevenueCat and Stripe.
- **Servers you add:** Jellyfin or Audiobookshelf servers and a Hardcover account are only contacted after you add them.

There's no analytics or tracking. See the [BookPlayer privacy policy](https://bookplayer.app/privacy/).

## Configuration

| Variable                    | Purpose                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `PUBLIC_API_BASE_URL`       | Backend base URL, default `https://api.bookplayer.app/v1`                                                   |
| `PUBLIC_GOOGLE_CLIENT_ID`   | OAuth client for Sign in with Google. Leave empty to hide the button.                                       |
| `PUBLIC_REVENUECAT_API_KEY` | RevenueCat Web Billing key. Leave empty to fall back to the passkey login's `has_subscription`.             |
| `PUBLIC_APPLE_CLIENT_ID`    | Services ID for Sign in with Apple on the web. Leave empty to hide the button.                              |
| `PUBLIC_APPLE_REDIRECT_URI` | Return URL registered with that Services ID. Defaults to the page origin.                                   |
| `API_PROXY_TARGET`          | Dev only: forward `/api/*` from the dev server to a local backend; pair with `PUBLIC_API_BASE_URL=/api/v1`. |

## How it maps to the phone apps

| Android                   | Web                                                                            |
| ------------------------- | ------------------------------------------------------------------------------ |
| Room `bookplayer.db`      | IndexedDB `bookplayer` with the same tables                                    |
| Processed files directory | Origin Private File System `processed/<relativePath>`                          |
| `sync_tasks` worker       | `core/sync/outbox.ts`: per-queue serial workers, merge per uuid, retry forever |
| Media3 player             | `core/player/engine.ts` over one `HTMLAudioElement` plus the Media Session API |
| DataStore preferences     | `core/settings.ts`, same keys and defaults                                     |
| Encrypted token           | AES-GCM under a non-extractable key in IndexedDB                               |

## License

BookPlayer is licensed under the [GNU General Public License v3.0](LICENSE), like the [iOS](https://github.com/TortugaPower/BookPlayer) and Android apps.
