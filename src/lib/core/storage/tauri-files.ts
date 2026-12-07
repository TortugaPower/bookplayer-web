/**
 * Desktop implementation of FileStore over the app data directory
 * (`<AppData>/processed/<relativePath>`), served to the audio element through
 * `media://` (src-tauri/src/media.rs).
 */
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import * as fs from '@tauri-apps/plugin-fs';
import { uuid } from '../id';
import { mediaType } from '../paths';
import type { FileStore, StoredFile } from './files';

const BASE = { baseDir: fs.BaseDirectory.AppData };
const rel = (p: string) => `processed/${p}`;

async function ensureParent(p: string): Promise<void> {
	const dir = rel(p).split('/').slice(0, -1).join('/');
	await fs.mkdir(dir, { ...BASE, recursive: true });
}

/**
 * Bytes cross to Rust a few MB at a time. `writeFile` with a Uint8Array sends
 * raw bytes, where a FileHandle's `write` would send them as a JSON array, so
 * each chunk is appended with its own `writeFile`.
 */
const WRITE_CHUNK = 8 * 1024 * 1024;

async function writeStream(p: string, stream: ReadableStream<Uint8Array>): Promise<number> {
	await ensureParent(p);
	const reader = stream.getReader();
	const buffer = new Uint8Array(WRITE_CHUNK);
	let filled = 0;
	let written = 0;
	const flush = async () => {
		// The first write creates or truncates the file; later ones append.
		await fs.writeFile(rel(p), buffer.slice(0, filled), { ...BASE, append: written > 0 });
		written += filled;
		filled = 0;
	};
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			let offset = 0;
			while (offset < value.byteLength) {
				const n = Math.min(WRITE_CHUNK - filled, value.byteLength - offset);
				buffer.set(value.subarray(offset, offset + n), filled);
				filled += n;
				offset += n;
				if (filled === WRITE_CHUNK) await flush();
			}
		}
		if (filled > 0 || written === 0) await flush();
	} catch (err) {
		await reader.cancel().catch(() => {});
		await fs.remove(rel(p), BASE).catch(() => {});
		throw err;
	} finally {
		reader.releaseLock();
	}
	return written;
}

async function readRange(p: string, start: number, end: number): Promise<Uint8Array> {
	const file = await fs.open(rel(p), { ...BASE, read: true });
	try {
		await file.seek(start, fs.SeekMode.Start);
		const out = new Uint8Array(Math.max(0, end - start));
		let got = 0;
		while (got < out.length) {
			const n = await file.read(out.subarray(got));
			if (n === null) break;
			got += n;
		}
		return got === out.length ? out : out.slice(0, got);
	} finally {
		await file.close();
	}
}

async function open(p: string): Promise<StoredFile | null> {
	let size: number;
	try {
		size = (await fs.stat(rel(p), BASE)).size;
	} catch {
		return null;
	}
	return {
		size,
		slice: async (a, b) => new Blob([(await readRange(p, a, Math.min(b, size))) as BlobPart]),
		blob: null,
		// Native (src-tauri/src/upload.rs): the HTTP plugin would send the body to Rust
		// as a JSON array of numbers, and an upload's 64 MB parts froze the app.
		// Cancelled through `signal`, as the page's own fetch is: sign-out, a plan that
		// lost uploads, an upload S3 no longer has.
		putRange: async (url, start, end, signal) => {
			if (signal?.aborted) return null;
			const id = uuid();
			const cancel = () => void invoke('cancel_upload', { id }).catch(() => undefined);
			signal?.addEventListener('abort', cancel, { once: true });
			try {
				return await invoke<number>('upload_part', { id, key: p, start, end, url });
			} catch (err) {
				if (!signal?.aborted) console.warn('Part upload failed', err);
				return null;
			} finally {
				signal?.removeEventListener('abort', cancel);
			}
		}
	};
}

/**
 * Copy a file from anywhere on disk (one the open dialog returned, which puts
 * it in the fs scope) into the store under `key`. Native: nothing crosses into
 * the webview.
 */
export async function copyIntoStore(absolutePath: string, key: string): Promise<void> {
	await ensureParent(key);
	await fs.copyFile(absolutePath, rel(key), { toPathBaseDir: fs.BaseDirectory.AppData });
}

export function createTauriFiles(): FileStore {
	return {
		write: async (p, blob) => {
			await writeStream(p, blob.stream());
		},
		writeStream,
		open,
		read: async (p) => {
			try {
				const bytes = await fs.readFile(rel(p), BASE);
				return new Blob([bytes as BlobPart]);
			} catch {
				return null;
			}
		},
		exists: (p) => fs.exists(rel(p), BASE).catch(() => false),
		delete: async (p) => {
			try {
				await fs.remove(rel(p), BASE);
			} catch {
				/* already gone */
			}
		},
		deleteTree: async (p) => {
			try {
				await fs.remove(rel(p), { ...BASE, recursive: true });
			} catch {
				/* already gone */
			}
		},
		move: async (from, to) => {
			await ensureParent(to);
			await fs.rename(rel(from), rel(to), {
				oldPathBaseDir: fs.BaseDirectory.AppData,
				newPathBaseDir: fs.BaseDirectory.AppData
			});
		},
		// Through media:// (src-tauri/src/media.rs), which sends the type named here: the
		// asset protocol guesses it from the bytes, and WebKit won't play an M4B as it guesses.
		playbackUrl: async (p, name) => {
			if (!(await fs.exists(rel(p), BASE).catch(() => false))) return null;
			const type = name ? mediaType(name) : null;
			const url = convertFileSrc(p, 'media');
			return type ? `${url}?type=${encodeURIComponent(type)}` : url;
		},
		releaseUrl: () => undefined,
		// Native (src-tauri/src/download.rs): through the HTTP plugin every chunk came
		// into the page and went back out to be written.
		downloadInto: async (p, url, headers) => {
			const r = await invoke<{
				status: number;
				content_type: string | null;
				head: number[];
				written: number;
			}>('download_to_store', { url, headers, key: p });
			return {
				status: r.status,
				contentType: r.content_type,
				head: Uint8Array.from(r.head),
				written: r.written
			};
		},
		estimate: async () => null,
		requestPersistence: async () => true,
		storageCritical: async () => false
	};
}
