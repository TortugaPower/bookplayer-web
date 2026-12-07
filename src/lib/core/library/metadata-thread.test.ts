import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoredFile } from '../storage/files';
import { parseOffThread, useWorkerForTests } from './metadata-thread';
import { parseStored } from './local-metadata';

const m4b = new Uint8Array(readFileSync(new URL('./fixtures/chapters.m4b', import.meta.url)));

/** A desktop stored file: no Blob, read by range. */
function stored(bytes = m4b): StoredFile & { reads: number } {
	const file = {
		size: bytes.length,
		blob: null,
		reads: 0,
		slice: async (a: number, b: number) => {
			file.reads++;
			return new Blob([bytes.slice(a, b)]);
		}
	};
	return file;
}

type Listener = (e: { data: unknown }) => void;

/**
 * A worker that answers like the real one, but on the test's thread: a stored
 * file is read through `range` messages, as the desktop does.
 */
class FakeWorker {
	listeners: Record<string, Listener[]> = { message: [], error: [] };
	sent: unknown[] = [];
	terminated = false;
	private ranges = new Map<number, (data: ArrayBuffer | null) => void>();
	private key = 0;
	constructor(private failOn: 'never' | 'parse' = 'never') {}
	addEventListener(type: string, l: Listener) {
		this.listeners[type].push(l);
	}
	emit(type: string, data?: unknown) {
		for (const l of this.listeners[type]) l({ data });
	}
	terminate() {
		this.terminated = true;
	}
	async postMessage(msg: {
		type: string;
		id: number;
		size?: number;
		key?: number;
		data?: ArrayBuffer | null;
	}) {
		this.sent.push(msg);
		if (msg.type === 'range') {
			this.ranges.get(msg.key!)?.(msg.data ?? null);
			return;
		}
		if (this.failOn === 'parse') {
			this.emit('error');
			return;
		}
		const id = msg.id;
		const meta = await parseStored({
			size: msg.size!,
			blob: null,
			slice: (start, end) =>
				new Promise((resolve, reject) => {
					const key = this.key++;
					this.ranges.set(key, (data) =>
						data ? resolve(new Blob([data])) : reject(new Error('Range read failed'))
					);
					this.emit('message', { type: 'range', id, key, start, end });
				})
		});
		this.emit('message', { type: 'done', id, meta });
	}
}

afterEach(() => useWorkerForTests(null));

describe('reading metadata off the page', () => {
	it('reads a desktop stored file through the worker, a range at a time', async () => {
		const fake = new FakeWorker();
		useWorkerForTests(() => fake as unknown as Worker);
		const file = stored();
		const meta = await parseOffThread(file);
		const expected = await parseStored(stored());
		expect(meta.duration).toBe(expected.duration);
		expect(meta.chapters.map((c) => c.title)).toEqual(expected.chapters.map((c) => c.title));
		// The page only answered ranges; the worker did the parse.
		expect(file.reads).toBeGreaterThan(0);
		expect(fake.sent[0]).toMatchObject({ type: 'parse', size: m4b.length });
	});

	it('reads on the page when no worker can start', async () => {
		useWorkerForTests(null);
		const meta = await parseOffThread(stored());
		expect(meta.chapters.map((c) => c.title)).toEqual(['Opening', 'Middle', 'Ending']);
	});

	it('moves its jobs to the page, and stops it, when the worker fails', async () => {
		const fake = new FakeWorker('parse');
		useWorkerForTests(() => fake as unknown as Worker);
		const meta = await parseOffThread(stored());
		expect(meta.chapters.map((c) => c.title)).toEqual(['Opening', 'Middle', 'Ending']);
		expect(fake.terminated).toBe(true);
	});

	it("answers a range for a job that moved with nothing, so the worker's read fails", async () => {
		const fake = new FakeWorker('parse');
		useWorkerForTests(() => fake as unknown as Worker);
		await parseOffThread(stored());
		fake.emit('message', { type: 'range', id: 0, key: 7, start: 0, end: 10 });
		await vi.waitFor(() =>
			expect(fake.sent.at(-1)).toMatchObject({ type: 'range', key: 7, data: null })
		);
	});
});
