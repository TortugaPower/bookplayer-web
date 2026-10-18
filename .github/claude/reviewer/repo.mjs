// The per-repository half of the sandbox. Everything else in this directory is portable; this file and
// `../review-guide.md` are the two that change when the harness is copied to another repository. A copy that
// keeps these lists gets rules that match nothing of its own and no rule naming its secret files — so review
// both when you port.

// Files in the checkout that hold credentials even though they are gitignored. `.env` is the one this repository
// has: the generic path rules in sandbox.mjs already refuse it (and `.env.local` and friends) while leaving
// `.env.example` readable, so naming it here is belt and braces. It is also what keeps this list non-empty, which
// it must be: an empty list compiles into a rule that matches every path. Name any file a future build or release
// step writes from Actions secrets here (a Tauri updater key, signing material) the day that step lands.
// `.example`/`.template`/`.sample` copies stay readable.
export const REPO_SECRET_FILES = ['.env'];

// Secret SHAPES this repository's code and configuration can contain, applied by `redact` after the generic ones
// (Anthropic keys, GitHub tokens, PEM private keys). Each entry carries the example(s) that prove it and a
// look-alike that must pass untouched: the harness's own test runs both, so a shape cannot be listed without
// working and cannot eat prose.
export const REPO_SECRET_SHAPES = [
  {
    // A BookPlayer API session token is a JWT, and this repository moves one around in plain sight: the desktop
    // sign-in hands it back through the `bookplayer://auth?token=...` link, and tests or fixtures that exercise
    // that path may carry a real-looking one. Any three-part `eyJ...` token, which also covers Hardcover's.
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
    replacement: '[redacted token]',
    example: [
      'bookplayer://auth?state=ab12&token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVl&id=1',
      'Authorization: Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6ImFiYyIsImlhdCI6MTJ9.QUJDREVGR0hJSktMTU5P',
    ],
    keeps: 'eyJ is how a base64url JSON object begins; see the handoff docs',
  },
  {
    // An OAuth client id (the app's PUBLIC_GOOGLE_CLIENT_ID setting): embedded in the public bundle by design, but
    // the agent has no reason to repeat one, and the same shape in a server config would not be public.
    pattern: /\b\d{6,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com\b/g,
    replacement: '[redacted client id]',
    example: 'id 123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com set',
    keeps: 'the googleusercontent client id stays',
  },
  {
    // RevenueCat keys: `rcb_` is the Web Billing key this app ships (its PUBLIC_REVENUECAT_API_KEY setting), and
    // `rcb_sb_` its sandbox twin; the store prefixes cover the keys the mobile apps use, should one ever be pasted
    // into this repository.
    pattern: /\b(goog|appl|amzn|strp|rcb(?:_sb)?)_[A-Za-z0-9]{20,}\b/g,
    replacement: '[redacted]',
    example: ['rc rcb_' + 'A'.repeat(24) + ' set', 'sandbox rcb_sb_' + 'b'.repeat(24) + ' set'],
    keeps: 'a data-sync-task-uuid identifier',
  },
];
