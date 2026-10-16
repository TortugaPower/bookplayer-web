/**
 * Embedded metadata: duration, artwork, and chapters (MP4 `chap` track or
 * ID3v2 `CHAP` frames). Local files are parsed from the blob. Remote files are
 * parsed over HTTP Range requests so a moov atom at the end of an M4B does not
 * require the whole download.
 */
import { parseBlob, parseFromTokenizer, type IAudioMetadata } from 'music-metadata';
import { uuid } from '../id';
import type { Chapter } from '../types';

export interface ParsedMetadata {
	duration: number | null;
	artwork: Blob | null;
	chapters: Omit<Chapter, 'bookUuid'>[];
}

function convert(meta: IAudioMetadata, duration: number | null): ParsedMetadata {
	const pic = meta.common.picture?.[0];
	const artwork = pic
		? new Blob([pic.data as BlobPart], { type: pic.format || 'image/jpeg' })
		: null;
	const raw = meta.format.chapters ?? [];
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

export async function parseLocal(file: Blob): Promise<ParsedMetadata> {
	const meta = await parseBlob(file, { duration: true, skipPostHeaders: false });
	return convert(meta, meta.format.duration ?? null);
}

/**
 * The length as the browser's own decoder reports it. Used when the tags
 * carry no duration (headerless VBR MP3s, some Ogg and WebM files).
 */
export function probeDuration(file: Blob, timeoutMs = 15000): Promise<number | null> {
	if (typeof document === 'undefined') return Promise.resolve(null);
	return new Promise((resolve) => {
		const el = document.createElement('video');
		const url = URL.createObjectURL(file);
		const finish = (d: number | null) => {
			clearTimeout(timer);
			el.removeAttribute('src');
			el.load();
			URL.revokeObjectURL(url);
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

/** Parse a remote file over Range requests. Returns null when the server ignores Range. */
export async function parseRemote(
	url: string,
	knownDuration: number | null
): Promise<ParsedMetadata | null> {
	try {
		const { makeTokenizer } = await import('@tokenizer/http');
		const tokenizer = await makeTokenizer(url, { timeoutInSec: 30 });
		const meta = await parseFromTokenizer(tokenizer, { duration: false, skipPostHeaders: false });
		return convert(meta, knownDuration);
	} catch (err) {
		console.warn('Remote metadata parse failed', err);
		return null;
	}
}

/** The one synthetic chapter used when a file has none. */
export function syntheticChapter(bookUuid: string, title: string, duration: number): Chapter {
	return { id: uuid(), bookUuid, title, start: 0, duration, index: 0 };
}
