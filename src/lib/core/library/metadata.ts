/**
 * Embedded metadata: duration, artwork, and chapters (MP4 `chap` track or
 * ID3v2 `CHAP` frames). Local files are parsed from the blob. Remote files are
 * parsed over HTTP Range requests so a moov atom at the end of an M4B does not
 * require the whole download.
 */
import { parseBlob, type IAudioMetadata } from 'music-metadata';
import { uuid } from '../id';
import { appFetch } from '../net';
import { readMp4Chapters, type Mp4Chapter } from './mp4-chapters';
import type { StoredFile } from '../storage/files';
import type { Chapter } from '../types';

export interface ParsedMetadata {
	duration: number | null;
	artwork: Blob | null;
	chapters: Omit<Chapter, 'bookUuid'>[];
}

function convert(
	meta: IAudioMetadata,
	duration: number | null,
	mp4: Mp4Chapter[] | null = null
): ParsedMetadata {
	const pic = meta.common.picture?.[0];
	const artwork = pic
		? new Blob([pic.data as BlobPart], { type: pic.format || 'image/jpeg' })
		: null;
	// ID3 CHAP frames come from music-metadata; MP4 chapters from our own reader.
	const raw = meta.format.chapters?.length
		? meta.format.chapters.map((c) => ({ title: c.title, start: c.start }))
		: (mp4 ?? []);
	const chapters = raw
		.map((c, i) => ({
			id: uuid(),
			title: c.title ?? `Chapter ${i + 1}`,
			start: c.start ?? 0,
			duration: 0,
			index: i
		}))
		.sort((a, b) => a.start - b.start);
	const total = duration ?? meta.format.duration ?? 0;
	for (let i = 0; i < chapters.length; i++) {
		const end = i + 1 < chapters.length ? chapters[i + 1].start : total;
		chapters[i].duration = Math.max(0, end - chapters[i].start);
		chapters[i].index = i;
	}
	return { duration: meta.format.duration ?? duration, artwork, chapters };
}

/** The chapters music-metadata leaves out: an MP4's, when it found none of its own. */
async function mp4ChaptersFor(meta: IAudioMetadata, file: Blob): Promise<Mp4Chapter[] | null> {
	return meta.format.chapters?.length ? null : readMp4Chapters(file);
}

export async function parseLocal(file: Blob): Promise<ParsedMetadata> {
	const meta = await parseBlob(file, { duration: true, skipPostHeaders: false });
	return convert(meta, meta.format.duration ?? null, await mp4ChaptersFor(meta, file));
}

const READ_CHUNK = 1024 * 1024;

/**
 * A stored file as the Blob the parser reads, fetched a megabyte at a time.
 * The parser asks for a few bytes per call, and scanning an MP3 for its length
 * walks every frame, so reads go through a small cache of whole chunks.
 */
export function chunkedBlob(file: StoredFile, chunkSize = READ_CHUNK): Blob {
	const cache = new Map<number, Promise<Uint8Array>>();
	const chunk = (n: number) => {
		let hit = cache.get(n);
		if (!hit) {
			hit = file
				.slice(n * chunkSize, Math.min(file.size, (n + 1) * chunkSize))
				.then(async (b) => new Uint8Array(await b.arrayBuffer()));
			cache.set(n, hit);
			// Reads move forward: the last few chunks are enough.
			if (cache.size > 4) cache.delete(cache.keys().next().value!);
		}
		return hit;
	};
	const read = async (start: number, end: number): Promise<ArrayBuffer> => {
		const out = new Uint8Array(Math.max(0, end - start));
		for (let pos = start; pos < end;) {
			const n = Math.floor(pos / chunkSize);
			const data = await chunk(n);
			const from = pos - n * chunkSize;
			const take = Math.min(end - pos, data.length - from);
			if (take <= 0) break;
			out.set(data.subarray(from, from + take), pos - start);
			pos += take;
		}
		return out.buffer;
	};
	// Only what strtok3's BlobTokenizer uses: size, type and slice(...).arrayBuffer().
	return {
		size: file.size,
		type: '',
		slice: (start = 0, end = file.size) => ({ arrayBuffer: () => read(start, end) })
	} as unknown as Blob;
}

/** Parse a stored file without reading it whole. */
export async function parseStored(file: StoredFile): Promise<ParsedMetadata> {
	return parseLocal(file.blob ?? chunkedBlob(file));
}

/**
 * The length as the browser's own decoder reports it. Used when the tags
 * carry no duration (headerless VBR MP3s, some Ogg and WebM files).
 */
export function probeDuration(file: Blob | string, timeoutMs = 15000): Promise<number | null> {
	if (typeof document === 'undefined') return Promise.resolve(null);
	return new Promise((resolve) => {
		const el = document.createElement('video');
		// A URL (a stored file's playback link) is the caller's to release.
		const url = typeof file === 'string' ? file : URL.createObjectURL(file);
		const finish = (d: number | null) => {
			clearTimeout(timer);
			el.removeAttribute('src');
			el.load();
			if (typeof file !== 'string') URL.revokeObjectURL(url);
			resolve(d && Number.isFinite(d) && d > 0 ? d : null);
		};
		el.preload = 'metadata';
		el.muted = true;
		el.addEventListener('loadedmetadata', () => {
			if (Number.isFinite(el.duration)) return finish(el.duration);
			// Chrome reports Infinity for some streams until it seeks past the end.
			el.addEventListener('durationchange', () => finish(el.duration), { once: true });
			el.currentTime = 1e9;
		});
		el.addEventListener('error', () => finish(null));
		const timer = setTimeout(() => finish(null), timeoutMs);
		el.src = url;
	});
}

const REMOTE_TIMEOUT_MS = 30_000;
const TITLE_CHUNK = 64 * 1024;

/** The total length from a `Content-Range: bytes 0-1023/5000` header. */
function totalFromContentRange(header: string | null): number | null {
	const m = header?.match(/\/(\d+)\s*$/);
	return m ? Number(m[1]) : null;
}

/**
 * A remote file read with ranged GETs only. No HEAD: a storage link is signed
 * for GET alone, and S3 refuses any other method on it. The first read finds
 * the size, from Content-Range, and is kept, so the parser's opening reads
 * cost no second request.
 */
export async function openRemote(url: string, chunkSize = READ_CHUNK): Promise<StoredFile> {
	const get = async (start: number, end: number) => {
		// appFetch: the desktop app sends it natively, where no CORS rule hides Content-Range.
		const res = await appFetch(url, {
			headers: { Range: `bytes=${start}-${end - 1}` },
			signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS)
		});
		// A 200 is the whole file (the server ignored Range): stop it before it downloads.
		if (res.status !== 206) {
			await res.body?.cancel().catch(() => undefined);
			throw new Error(`Range read refused: HTTP ${res.status}`);
		}
		return res;
	};
	const first = await get(0, chunkSize);
	const size = totalFromContentRange(first.headers.get('Content-Range'));
	if (size === null) {
		await first.body?.cancel().catch(() => undefined);
		throw new Error('No readable Content-Range (CORS Expose-Headers?)');
	}
	const head = await first.blob();
	return {
		size,
		blob: null,
		slice: async (start, end) =>
			end <= head.size ? head.slice(start, end) : (await get(start, Math.min(end, size))).blob()
	};
}

/**
 * Parse a remote file over Range requests, without reading it whole. Returns
 * null when it can't be read that way, so the caller can try again later.
 */
export async function parseRemote(
	url: string,
	knownDuration: number | null,
	chunkSize = READ_CHUNK
): Promise<ParsedMetadata | null> {
	try {
		const remote = await openRemote(url, chunkSize);
		// No duration scan: for an MP3 that walks every frame, the whole file.
		const meta = await parseBlob(chunkedBlob(remote, chunkSize), {
			duration: false,
			skipPostHeaders: false
		});
		// Chapter titles can be spread through the audio, one small read each: smaller
		// chunks, so forty chapters cost forty small reads, not forty megabytes.
		const titles = chunkedBlob(remote, Math.min(chunkSize, TITLE_CHUNK));
		return convert(meta, knownDuration, await mp4ChaptersFor(meta, titles));
	} catch (err) {
		console.warn('Remote metadata parse failed', err);
		return null;
	}
}

/** The one synthetic chapter used when a file has none. */
export function syntheticChapter(bookUuid: string, title: string, duration: number): Chapter {
	return { id: uuid(), bookUuid, title, start: 0, duration, index: 0 };
}
