#!/usr/bin/env node
// Writes latest.json, the manifest the desktop app's updater reads, from a
// folder of release files and their .sig signatures (`tauri build` with
// bundle.createUpdaterArtifacts makes both).
//
// Usage: node infra/desktop-manifest.mjs <dir> <version> <base-url> [notes]
//   <dir>       the release files, flat
//   <base-url>  where <dir> will be served, e.g. https://download.bookplayer.app/desktop/v0.2.0
//
// The macOS build is universal, so one archive serves both Mac architectures.
// One installer per OS, and it is the one the updater installs: an app installed
// another way (an MSI or a .deb) would look for its own kind and fall back to this one.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, version, baseUrl, notes = ''] = process.argv.slice(2);
if (!dir || !version || !baseUrl) {
	console.error('Usage: node infra/desktop-manifest.mjs <dir> <version> <base-url> [notes]');
	process.exit(1);
}

const files = readdirSync(dir);
/** The one file the updater installs for each platform. */
const PLATFORMS = [
	{ keys: ['darwin-aarch64', 'darwin-x86_64'], match: (f) => f.endsWith('.app.tar.gz') },
	{ keys: ['windows-x86_64'], match: (f) => f.endsWith('-setup.exe') },
	{ keys: ['linux-x86_64'], match: (f) => f.endsWith('.AppImage') }
];

const platforms = {};
for (const { keys, match } of PLATFORMS) {
	const found = files.filter(match);
	if (found.length !== 1) {
		console.error(`Expected one file for ${keys.join(', ')}, found: ${found.join(', ') || 'none'}`);
		process.exit(1);
	}
	const file = found[0];
	if (!files.includes(`${file}.sig`)) {
		console.error(`${file} has no signature (${file}.sig)`);
		process.exit(1);
	}
	const entry = {
		signature: readFileSync(join(dir, `${file}.sig`), 'utf8').trim(),
		url: `${baseUrl.replace(/\/$/, '')}/${encodeURIComponent(file)}`
	};
	for (const key of keys) platforms[key] = entry;
}

const manifest = { version, notes, pub_date: new Date().toISOString(), platforms };
writeFileSync(join(dir, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`latest.json: ${version}, ${Object.keys(platforms).join(', ')}`);
