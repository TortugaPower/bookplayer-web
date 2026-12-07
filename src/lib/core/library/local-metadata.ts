/**
 * Reading a file in hand: duration, artwork and chapters, with nothing from the
 * page or the network, so it also runs in the metadata worker
 * (metadata.worker.ts). metadata.ts re-exports it.
 */
import { parseBlob, type IAudioMetadata } from 'music-metadata';
import { uuid } from '../id';
import { readMp4Chapters, type Mp4Chapter } from './mp4-chapters';
import type { StoredFile } from '../storage/files';
import type { Chapter } from '../types';

export interface ParsedMetadata {
	duration: number | null;
	artwork: Blob | null;
	chapters: Omit<Chapter, 'bookUuid'>[];
}

export function convert(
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
export async function mp4ChaptersFor(
	meta: IAudioMetadata,
	file: Blob
): Promise<Mp4Chapter[] | null> {
	return meta.format.chapters?.length ? null : readMp4Chapters(file);
}

export async function parseLocal(file: Blob): Promise<ParsedMetadata> {
	const meta = await parseBlob(file, { duration: true, skipPostHeaders: false });
	return convert(meta, meta.format.duration ?? null, await mp4ChaptersFor(meta, file));
}

export const READ_CHUNK = 1024 * 1024;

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
