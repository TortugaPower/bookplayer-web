import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { ItemType, type LibraryItem, type SyncTask } from '../types';

const MiB = 1024 * 1024;

// S3 and the API, faked: parts S3 holds, and what each call did.
const s3 = { parts: new Set<number>(), putStatus: [] as (number | null)[], uploads: 0 };
const calls: string[] = [];
let completeErrors: (string | null)[] = [];
let startAnswer: 'started' | 'exists' | 'item_not_found' = 'started';
const saved: Record<string, unknown>[] = [];

vi.mock('$env/static/public', () => ({ PUBLIC_API_BASE_URL: '', PUBLIC_WEB_APP_URL: '' }));
vi.mock('../api/library', () => ({
	libraryApi: {
		uploadStart: vi.fn(async (b: { partSize: number }) => {
			calls.push('start');
			if (startAnswer === 'exists') return { status: 'exists' };
			if (startAnswer === 'item_not_found')
				throw new ApiError(404, 'item_not_found', 'no item', null);
			s3.uploads++;
			s3.parts.clear();
			return {
				status: 'started',
				uploadId: `up-${s3.uploads}`,
				partSize: b.partSize,
				partCount: 0
			};
		}),
		uploadedParts: vi.fn(async () => {
			calls.push('list');
			return [...s3.parts].map((partNumber) => ({ partNumber, size: 0 }));
		}),
		partUrls: vi.fn(async (b: { partNumbers: number[] }) => {
			calls.push(`url:${b.partNumbers.join(',')}`);
			// As the API sends it: Unix seconds on the server's clock, here long past,
			// as if this device's clock ran far ahead.
			return b.partNumbers.map((n) => ({ partNumber: n, url: `https://s3/${n}`, expiresAt: 1 }));
		}),
		uploadComplete: vi.fn(async () => {
			calls.push('complete');
			const err = completeErrors.shift();
			if (err) throw new ApiError(409, err, err, null);
			return { synced: true };
		})
	}
}));
vi.mock('../net', () => ({
	resolveApiBase: (b: string) => b,
	appFetch: vi.fn(async (url: string) => {
		const n = Number(url.split('/').pop());
		const status = s3.putStatus.length ? s3.putStatus.shift()! : 200;
		calls.push(`put:${n}:${status}`);
		if (status === null) throw new TypeError('network');
		if (status >= 200 && status < 300) s3.parts.add(n);
		return new Response(null, { status });
	})
}));
vi.mock('./outbox', async () => {
	class ParkedError extends Error {}
	return {
		ParkedError,
		saveTaskPayload: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
			if (!('progress' in patch) || Object.keys(patch).length > 1) saved.push({ ...patch });
		})
	};
});

const { cancelUploads, runUpload, REQUESTED_PART_SIZE } = await import('./multipart');

const item = { uuid: 'book-1', type: ItemType.BOOK } as LibraryItem;
/** A file of `parts` full parts plus a short last one. */
const fileOf = (parts: number) =>
	new Blob([new Uint8Array((parts - 1) * REQUESTED_PART_SIZE + MiB)]);
const task = (payload: Record<string, unknown> = {}) =>
	({ id: 't1', payload: { uuid: 'book-1', ...payload } }) as unknown as SyncTask;

function deps(file: Blob) {
	// Stored files are read a part at a time.
	const stored = {
		size: file.size,
		slice: async (a: number, b: number) => file.slice(a, b),
		blob: null
	};
	return {
		readFile: vi.fn(async () => stored),
		markSynced: vi.fn(async () => undefined),
		reregister: vi.fn(async () => undefined)
	};
}

beforeEach(() => {
	s3.parts.clear();
	s3.putStatus = [];
	s3.uploads = 0;
	calls.length = 0;
	saved.length = 0;
	completeErrors = [];
	startAnswer = 'started';
});

describe('multipart upload', () => {
	it('starts, saves its state before any part, sends every part and lets the server confirm', async () => {
		const d = deps(fileOf(3));
		await runUpload(task(), item, d);
		expect(calls[0]).toBe('start');
		expect(saved[0]).toMatchObject({ uploadId: 'up-1', fileSize: fileOf(3).size });
		expect([...s3.parts].sort()).toEqual([1, 2, 3]);
		expect(calls.at(-1)).toBe('complete');
		expect(d.markSynced).toHaveBeenCalledOnce();
	});

	it('sends parts natively when the stored file can (desktop), never reading them into the page', async () => {
		const d = deps(fileOf(2));
		const stored = await d.readFile();
		const sent: [number, number][] = [];
		const slice = vi.fn(stored.slice);
		Object.assign(stored, {
			slice,
			putRange: vi.fn(async (url: string, a: number, b: number) => {
				sent.push([a, b]);
				s3.parts.add(Number(url.split('/').pop()));
				return 200;
			})
		});
		await runUpload(task(), item, d);
		expect(sent).toEqual([
			[0, REQUESTED_PART_SIZE],
			[REQUESTED_PART_SIZE, fileOf(2).size]
		]);
		expect(slice).not.toHaveBeenCalled();
		expect(calls.some((c) => c.startsWith('put:'))).toBe(false);
		expect(calls.at(-1)).toBe('complete');
	});

	it('stops native parts too when uploads are cancelled (sign-out, plan change)', async () => {
		const d = deps(fileOf(1));
		const stored = await d.readFile();
		const signals: AbortSignal[] = [];
		Object.assign(stored, {
			// The first send hangs until cancelled; the retry goes through.
			putRange: vi.fn(async (url: string, _a: number, _b: number, signal: AbortSignal) => {
				if (signals.push(signal) > 1) {
					s3.parts.add(Number(url.split('/').pop()));
					return 200;
				}
				return new Promise<number | null>((resolve) =>
					signal.addEventListener('abort', () => resolve(null))
				);
			})
		});
		const run = runUpload(task(), item, d).catch(() => undefined);
		await vi.waitFor(() => expect(signals).toHaveLength(1));
		cancelUploads();
		expect(signals[0].aborted).toBe(true);
		await run;
	});

	it('resumes from the parts S3 holds, never from memory', async () => {
		s3.uploads = 1;
		s3.parts = new Set([1, 2]);
		const f = fileOf(3);
		await runUpload(
			task({ uploadId: 'up-1', partSize: REQUESTED_PART_SIZE, fileSize: f.size }),
			item,
			deps(f)
		);
		expect(calls).not.toContain('start');
		expect(calls.filter((c) => c.startsWith('put:'))).toEqual(['put:3:200']);
	});

	it('asks for a new URL when S3 refuses one (403) and resends', async () => {
		s3.putStatus = [403];
		await runUpload(task(), item, deps(fileOf(1)));
		expect(calls.filter((c) => c.startsWith('url:1'))).toHaveLength(2);
		expect(s3.parts.has(1)).toBe(true);
	});

	it('asks for part URLs in batches, not one request per part', async () => {
		await runUpload(task(), item, deps(fileOf(6)));
		const asks = calls.filter((c) => c.startsWith('url:'));
		expect(asks).toEqual(['url:1,2,3,4,5,6']);
		expect([...s3.parts].sort()).toEqual([1, 2, 3, 4, 5, 6]);
	});

	it('restarts when S3 lost the upload (404), counting it', async () => {
		s3.putStatus = [404];
		await runUpload(task(), item, deps(fileOf(1)));
		expect(calls.filter((c) => c === 'start')).toHaveLength(2);
		expect(saved.some((s) => s.uploadId === null && s.restartCount === 1)).toBe(true);
	});

	it('resends the gaps when complete reports parts missing', async () => {
		completeErrors = ['parts_missing'];
		await runUpload(task(), item, deps(fileOf(2)));
		expect(calls.filter((c) => c === 'complete')).toHaveLength(2);
		expect(calls.filter((c) => c === 'start')).toHaveLength(1);
	});

	it('is done at once when S3 already holds the file', async () => {
		startAnswer = 'exists';
		const d = deps(fileOf(2));
		await runUpload(task(), item, d);
		expect(calls).toEqual(['start']);
		expect(d.markSynced).toHaveBeenCalledOnce();
	});

	it('forgets a held upload whose file changed size, without counting a restart', async () => {
		await runUpload(
			task({ uploadId: 'old', partSize: REQUESTED_PART_SIZE, fileSize: 123, restartCount: 2 }),
			item,
			deps(fileOf(1))
		);
		expect(saved[0]).toMatchObject({ uploadId: null, restartCount: 2 });
		expect(calls[0]).toBe('start');
	});

	it('parks after the restart budget of 3', async () => {
		s3.putStatus = [404, 404, 404, 404];
		await expect(runUpload(task(), item, deps(fileOf(1)))).rejects.toThrow(/NoSuchUpload/);
		expect(calls.filter((c) => c === 'start')).toHaveLength(4);
		expect(saved.at(-1)).toMatchObject({ uploadId: null, restartCount: 0 });
	});

	it('re-registers a book the server no longer has, once per session', async () => {
		startAnswer = 'item_not_found';
		const d = deps(fileOf(1));
		const other = { ...item, uuid: 'book-2' };
		await runUpload(task(), other, d);
		await runUpload(task(), other, d);
		expect(d.reregister).toHaveBeenCalledOnce();
	});

	it('drops an empty file and parks one over 10 GiB', async () => {
		await runUpload(task(), item, deps(new Blob([])));
		expect(calls).toEqual([]);
		const huge = { size: 10 * 1024 * MiB + 1 } as Blob;
		await expect(runUpload(task(), item, deps(huge))).rejects.toThrow(/file_too_large/);
	});
});
