import { describe, expect, it } from 'vitest';
import { chunkedBlob } from './metadata';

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
