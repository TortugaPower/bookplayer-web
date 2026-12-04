/**
 * Chapters of an MP4/M4B, read straight from its atoms. music-metadata only
 * finds them when the index (moov) comes before the audio (mdat), and most
 * audiobooks have it after; it also fails on chapter tracks that hold several
 * titles in one chunk, as ffmpeg writes them.
 *
 * Two forms, as iOS (AVFoundation) and Android (Media3) read them:
 *   - a QuickTime chapter track: the audio track's `tref/chap` names a text
 *     track whose samples are the titles, timed by that track's `stts`;
 *   - Nero chapters: `moov/udta/chpl`, used when there is no chapter track.
 *
 * Reads only the atoms it needs, through `blob.slice`, so a cloud copy costs a
 * few ranged reads and a stored file is never read whole.
 */

export interface Mp4Chapter {
	title: string;
	/** Seconds. */
	start: number;
}

interface Atom {
	type: string;
	/** Payload start and end, after the header. */
	start: number;
	end: number;
}

type Read = (start: number, end: number) => Promise<DataView>;

const latin1 = new TextDecoder('latin1');

async function children(read: Read, start: number, end: number): Promise<Atom[]> {
	const out: Atom[] = [];
	for (let pos = start; pos + 8 <= end;) {
		const h = await read(pos, Math.min(pos + 16, end));
		let size = h.getUint32(0);
		const type = latin1.decode(new Uint8Array(h.buffer, h.byteOffset + 4, 4));
		let header = 8;
		if (size === 1) {
			if (h.byteLength < 16) break;
			size = Number(h.getBigUint64(8));
			header = 16;
		} else if (size === 0) {
			size = end - pos;
		}
		if (size < header || pos + size > end) break;
		out.push({ type, start: pos + header, end: pos + size });
		pos += size;
	}
	return out;
}

const find = (atoms: Atom[], type: string) => atoms.find((a) => a.type === type);

async function path(read: Read, from: Atom, ...types: string[]): Promise<Atom | undefined> {
	let at: Atom | undefined = from;
	for (const t of types) {
		if (!at) return undefined;
		at = find(await children(read, at.start, at.end), t);
	}
	return at;
}

interface Track {
	id: number;
	chapterIds: number[];
	timescale: number;
	stbl: Atom | undefined;
}

async function readTrack(read: Read, trak: Atom): Promise<Track | null> {
	const kids = await children(read, trak.start, trak.end);
	const tkhd = find(kids, 'tkhd');
	const mdia = find(kids, 'mdia');
	if (!tkhd || !mdia) return null;
	const th = await read(tkhd.start, Math.min(tkhd.start + 24, tkhd.end));
	const id = th.getUint8(0) === 1 ? th.getUint32(20) : th.getUint32(12);
	const chap = await path(read, find(kids, 'tref') ?? { type: '', start: 0, end: 0 }, 'chap');
	const chapterIds: number[] = [];
	if (chap) {
		const v = await read(chap.start, chap.end);
		for (let i = 0; i + 4 <= v.byteLength; i += 4) chapterIds.push(v.getUint32(i));
	}
	const mdiaKids = await children(read, mdia.start, mdia.end);
	const mdhd = find(mdiaKids, 'mdhd');
	let timescale = 0;
	if (mdhd) {
		const v = await read(mdhd.start, Math.min(mdhd.start + 24, mdhd.end));
		timescale = v.getUint8(0) === 1 ? v.getUint32(20) : v.getUint32(12);
	}
	const minf = find(mdiaKids, 'minf');
	const stbl = minf ? await path(read, minf, 'stbl') : undefined;
	return { id, chapterIds, timescale, stbl };
}

/** The titles of a text track's samples, with their start times. */
async function trackChapters(read: Read, track: Track): Promise<Mp4Chapter[] | null> {
	if (!track.stbl || !track.timescale) return null;
	const kids = await children(read, track.stbl.start, track.stbl.end);
	const table = async (type: string) => {
		const a = find(kids, type);
		return a ? read(a.start, a.end) : null;
	};
	const [stts, stsz, stsc, stco, co64] = await Promise.all(
		['stts', 'stsz', 'stsc', 'stco', 'co64'].map(table)
	);
	const offsets = stco ?? co64;
	if (!stts || !stsz || !stsc || !offsets) return null;

	const uniform = stsz.getUint32(4);
	const sizeOf = (i: number) => (uniform ? uniform : stsz.getUint32(12 + i * 4));
	const sampleCount = stsz.getUint32(8);

	// Counts come from the file: a corrupt one can claim billions of samples, so
	// stop at the number of samples the track has.
	const starts: number[] = [];
	let t = 0;
	for (let i = 0, n = stts.getUint32(4); i < n && starts.length < sampleCount; i++) {
		const count = stts.getUint32(8 + i * 8);
		const delta = stts.getUint32(12 + i * 8);
		for (let k = 0; k < count && starts.length < sampleCount; k++, t += delta) starts.push(t);
	}

	const chunkCount = offsets.getUint32(4);
	const chunkOffset = (c: number) =>
		stco ? stco.getUint32(8 + c * 4) : Number(co64!.getBigUint64(8 + c * 8));
	const runs = stsc.getUint32(4);
	const positions: number[] = [];
	for (let r = 0; r < runs; r++) {
		const first = stsc.getUint32(8 + r * 12) - 1;
		const perChunk = stsc.getUint32(12 + r * 12);
		const next = r + 1 < runs ? stsc.getUint32(8 + (r + 1) * 12) - 1 : chunkCount;
		for (let c = first; c < next; c++) {
			let pos = chunkOffset(c);
			for (let k = 0; k < perChunk && positions.length < sampleCount; k++) {
				positions.push(pos);
				pos += sizeOf(positions.length - 1);
			}
		}
	}

	const out: Mp4Chapter[] = [];
	const n = Math.min(positions.length, starts.length);
	for (let i = 0; i < n; i++) {
		const size = sizeOf(i);
		if (size < 2) continue;
		const v = await read(positions[i], positions[i] + size);
		const len = Math.min(v.getUint16(0), size - 2);
		const bytes = new Uint8Array(v.buffer, v.byteOffset + 2, len);
		const utf16 = len >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff;
		const title = new TextDecoder(utf16 ? 'utf-16be' : 'utf-8').decode(
			utf16 ? bytes.subarray(2) : bytes
		);
		out.push({ title: title.trim(), start: starts[i] / track.timescale });
	}
	return out.length ? out : null;
}

/** Nero chapters: `chpl`, starts in 100 ns units. */
async function neroChapters(read: Read, chpl: Atom): Promise<Mp4Chapter[] | null> {
	const v = await read(chpl.start, chpl.end);
	let p = 4;
	if (v.getUint8(0) === 1) p += 4; // version 1 (what ffmpeg writes): four reserved bytes
	if (p >= v.byteLength) return null;
	const count = v.getUint8(p++);
	const out: Mp4Chapter[] = [];
	const utf8 = new TextDecoder('utf-8');
	for (let i = 0; i < count && p + 9 <= v.byteLength; i++) {
		const start = Number(v.getBigUint64(p)) / 1e7;
		const len = v.getUint8(p + 8);
		p += 9;
		if (p + len > v.byteLength) break;
		out.push({ title: utf8.decode(new Uint8Array(v.buffer, v.byteOffset + p, len)).trim(), start });
		p += len;
	}
	return out.length ? out : null;
}

/** The file's chapters in order, or null when it isn't an MP4 or has none. */
export async function readMp4Chapters(blob: Blob): Promise<Mp4Chapter[] | null> {
	const read: Read = async (start, end) => {
		const buf = await blob.slice(start, Math.min(end, blob.size)).arrayBuffer();
		return new DataView(buf);
	};
	try {
		const top = await children(read, 0, blob.size);
		if (top[0]?.type !== 'ftyp') return null;
		const moov = find(top, 'moov');
		if (!moov) return null;
		const moovKids = await children(read, moov.start, moov.end);
		const tracks = (
			await Promise.all(moovKids.filter((a) => a.type === 'trak').map((a) => readTrack(read, a)))
		).filter((t): t is Track => !!t);
		const ids = new Set(tracks.flatMap((t) => t.chapterIds));
		const chapterTrack = tracks.find((t) => ids.has(t.id));
		const fromTrack = chapterTrack ? await trackChapters(read, chapterTrack) : null;
		if (fromTrack) return fromTrack;
		const udta = find(moovKids, 'udta');
		const chpl = udta ? await path(read, udta, 'chpl') : undefined;
		return chpl ? await neroChapters(read, chpl) : null;
	} catch (err) {
		console.warn('MP4 chapters unreadable', err);
		return null;
	}
}
