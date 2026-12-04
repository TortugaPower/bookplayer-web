import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readMp4Chapters } from './mp4-chapters';
import { parseLocal } from './metadata';

const fixture = (name: string) =>
	new Blob([readFileSync(new URL(`./fixtures/${name}`, import.meta.url))]);

const expected = [
	{ title: 'Opening', start: 0 },
	{ title: 'Middle', start: 2 },
	{ title: 'Ending', start: 4 }
];

/** An atom: 32-bit size, type, payload. */
function atom(type: string, ...payload: Uint8Array[]): Uint8Array {
	const size = 8 + payload.reduce((n, p) => n + p.length, 0);
	const out = new Uint8Array(size);
	new DataView(out.buffer).setUint32(0, size);
	out.set(new TextEncoder().encode(type), 4);
	let at = 8;
	for (const p of payload) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/**
 * Nero chapters: version and flags, four reserved bytes in version 1 (what
 * ffmpeg writes), the count, then each 64-bit start in 100 ns and a sized title.
 */
function chpl(chapters: { title: string; start: number }[], version = 1): Uint8Array {
	const reserved = version === 1 ? [0, 0, 0, 0] : [];
	const parts: number[] = [version, 0, 0, 0, ...reserved, chapters.length];
	for (const c of chapters) {
		const t = new TextEncoder().encode(c.title);
		const start = new Uint8Array(8);
		new DataView(start.buffer).setBigUint64(0, BigInt(c.start * 1e7));
		parts.push(...start, t.length, ...t);
	}
	return atom('chpl', Uint8Array.from(parts));
}

describe('MP4 chapters', () => {
	it('reads the chapter track when the index comes after the audio, as in most M4Bs', async () => {
		expect(await readMp4Chapters(fixture('chapters.m4b'))).toEqual(expected);
	});

	it('reads it when the index comes first, with several titles in one chunk', async () => {
		expect(await readMp4Chapters(fixture('chapters-faststart.m4b'))).toEqual(expected);
	});

	it.each([1, 0])('falls back to Nero chapters (version %i) without a chapter track', async (v) => {
		const nero = chpl(
			[
				{ title: 'Uno', start: 0 },
				{ title: 'Dos', start: 90.5 }
			],
			v
		);
		const file = new Blob([
			atom('ftyp', new TextEncoder().encode('M4B 0000')),
			atom('moov', atom('udta', nero))
		] as BlobPart[]);
		expect(await readMp4Chapters(file)).toEqual([
			{ title: 'Uno', start: 0 },
			{ title: 'Dos', start: 90.5 }
		]);
	});

	it('reads the Nero chapters ffmpeg wrote into the fixture', async () => {
		const bytes = new Uint8Array(await fixture('chapters.m4b').arrayBuffer());
		const at = new TextDecoder('latin1').decode(bytes).indexOf('chpl') - 4;
		const size = new DataView(bytes.buffer).getUint32(at);
		const file = new Blob([
			atom('ftyp', new TextEncoder().encode('M4B 0000')),
			atom('moov', atom('udta', bytes.slice(at, at + size)))
		] as BlobPart[]);
		expect(await readMp4Chapters(file)).toEqual(expected);
	});

	it("stops at the track's sample count when a corrupt table claims billions", async () => {
		// The fixture with its chapter track's first stts count set to 0xFFFFFFFF.
		const bytes = new Uint8Array(await fixture('chapters.m4b').arrayBuffer());
		const text = new TextDecoder('latin1').decode(bytes);
		const stts = text.indexOf('stts', text.indexOf('text'));
		new DataView(bytes.buffer).setUint32(stts + 12, 0xffffffff);
		const got = await readMp4Chapters(new Blob([bytes]));
		expect(got?.map((c) => c.title)).toEqual(['Opening', 'Middle', 'Ending']);
	});

	it('leaves anything else alone', async () => {
		expect(await readMp4Chapters(new Blob([new TextEncoder().encode('ID3\u0004')]))).toBeNull();
		expect(await readMp4Chapters(new Blob([]))).toBeNull();
	});

	it('gives an imported M4B its chapters, with their lengths', async () => {
		const meta = await parseLocal(fixture('chapters.m4b'));
		expect(meta.chapters.map((c) => [c.title, c.start, Math.round(c.duration * 10) / 10])).toEqual([
			['Opening', 0, 2],
			['Middle', 2, 2],
			['Ending', 4, 2.1]
		]);
	});
});
