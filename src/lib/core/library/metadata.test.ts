import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chunkedBlob, parseRemote } from './metadata';

const MiB = 1024 * 1024;

describe('reading a stored file in chunks', () => {
	// 2.5 MiB of numbered bytes, read only through range slices.
	const bytes = Uint8Array.from({ length: 2.5 * MiB }, (_, i) => (i * 7) % 251);
	let reads = 0;
	const stored = {
		size: bytes.length,
		blob: null,
		slice: async (a: number, b: number) => {
			reads++;
			return new Blob([bytes.slice(a, b)]);
		}
	};

	it('returns the same bytes as the whole file, across chunk edges', async () => {
		const blob = chunkedBlob(stored);
		for (const [a, b] of [
			[0, 16],
			[MiB - 3, MiB + 5],
			[2 * MiB - 1, 2.5 * MiB],
			[10, 10]
		]) {
			const got = new Uint8Array(await blob.slice(a, b).arrayBuffer());
			expect(got).toEqual(bytes.slice(a, b));
		}
	});

	it('reads each chunk once while the parser walks forward', async () => {
		reads = 0;
		const blob = chunkedBlob(stored);
		for (let pos = 0; pos < bytes.length; pos += 417) await blob.slice(pos, pos + 4).arrayBuffer();
		expect(reads).toBe(3);
	});
});

describe('reading chapters from a cloud copy', () => {
	// 14 KB of AAC with three chapters, its moov atom at the end as most M4Bs have it.
	const m4b = new Uint8Array(readFileSync(new URL('./fixtures/chapters.m4b', import.meta.url)));
	const url = 'https://bucket.s3.amazonaws.com/book.m4b?X-Amz-Signature=abc';
	type Answer = (init?: RequestInit) => Response;

	/** S3 with a GET-signed link: any other method fails the signature. */
	const s3: Answer = (init) => {
		if ((init?.method ?? 'GET') !== 'GET') return new Response(null, { status: 403 });
		const m = new Headers(init?.headers).get('Range')?.match(/^bytes=(\d+)-(\d+)$/);
		if (!m) return new Response(m4b, { status: 200 });
		const end = Math.min(Number(m[2]), m4b.length - 1);
		return new Response(m4b.slice(Number(m[1]), end + 1), {
			status: 206,
			headers: { 'Content-Range': `bytes ${m[1]}-${end}/${m4b.length}` }
		});
	};
	const serve = (answer: Answer) => {
		const fetch = vi.fn(async (_: string, init?: RequestInit) => answer(init));
		vi.stubGlobal('fetch', fetch);
		return fetch;
	};
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('reads them with ranged GETs alone, which a GET-signed link allows', async () => {
		const fetch = serve(s3);
		// 4 KB chunks: the chapters sit past the first read, as in a real book.
		const meta = await parseRemote(url, 6, 4096);
		expect(meta?.chapters.map((c) => [c.title, c.start, c.duration])).toEqual([
			['Opening', 0, 2],
			['Middle', 2, 2],
			['Ending', 4, 2]
		]);
		expect(fetch.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true);
		expect(fetch.mock.calls.length).toBeGreaterThan(1);
	});

	it('gives up, rather than download the whole book, when Range is ignored', async () => {
		const cancel = vi.fn(async () => undefined);
		serve(() => {
			const res = new Response('whole file', { status: 200 });
			Object.defineProperty(res, 'body', { value: { cancel } });
			return res;
		});
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		expect(await parseRemote(url, 6)).toBeNull();
		expect(cancel).toHaveBeenCalled();
	});

	it('gives up when the size is hidden (Content-Range not exposed to the page)', async () => {
		serve(() => new Response('x', { status: 206 }));
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		expect(await parseRemote(url, 6)).toBeNull();
	});
});
