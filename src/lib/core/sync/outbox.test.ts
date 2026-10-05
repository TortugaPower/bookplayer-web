import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory stand-in for the Store interface, enough for the outbox.
const rows = new Map<string, Record<string, unknown>>();
const store = {
	secureKv: false,
	get: async (_t: string, key: string) => rows.get(key),
	getAll: async () => [...rows.values()],
	getByIndex: async (_t: string, ix: string, v: unknown) =>
		[...rows.values()].filter((r) => r[ix] === v),
	getOneByIndex: async (_t: string, ix: string, v: unknown) =>
		[...rows.values()].find((r) => r[ix] === v),
	countByIndex: async (_t: string, ix: string, v: unknown) =>
		[...rows.values()].filter((r) => r[ix] === v).length,
	put: async (_t: string, row: Record<string, unknown>) => void rows.set(row.id as string, row),
	putMany: async (_t: string, list: Record<string, unknown>[]) =>
		list.forEach((r) => rows.set(r.id as string, r)),
	delete: async (_t: string, key: string) => void rows.delete(key),
	clear: async () => rows.clear()
};
vi.mock('../db', () => ({ getStore: async () => store }));

const outbox = await import('./outbox');

beforeEach(() => {
	rows.clear();
	vi.stubGlobal('localStorage', { setItem: () => undefined, getItem: () => null });
});

describe('outbox', () => {
	it('merges updates for the same uuid into one pending task', async () => {
		await outbox.enqueue('update', { uuid: 'a', currentTime: 1 }, 'update:a');
		await outbox.enqueue('update', { uuid: 'a', currentTime: 9 }, 'update:a');
		const tasks = await outbox.listTasks();
		expect(tasks).toHaveLength(1);
		expect(tasks[0].payload.currentTime).toBe(9);
	});

	it('routes jobs to their queue and lists them queue by queue in order', async () => {
		await outbox.enqueue('upload_file', { uuid: 'f' });
		await outbox.enqueue('update', { uuid: 'x' }, 'update:x');
		await outbox.enqueue('upload_preference', { key: 'k' }, 'pref:k');
		const tasks = await outbox.listTasks();
		expect(tasks.map((t) => t.queueKey)).toEqual(['sync', 'file', 'preferences']);
	});

	it('runs tasks serially, removes them on success, and reports state', async () => {
		const seen: string[] = [];
		outbox.configureOutbox({ handler: async (t) => void seen.push(String(t.payload.uuid)) });
		await outbox.enqueue('update', { uuid: '1' }, 'update:1');
		await outbox.enqueue('update', { uuid: '2' }, 'update:2');
		await vi.waitFor(async () => expect(await outbox.listTasks()).toHaveLength(0), {
			timeout: 3000
		});
		expect(seen).toEqual(['1', '2']);
		await vi.waitFor(() => expect(outbox.queueStates().sync).toBe('idle'));
	});

	it('keeps a failed task with its error and retries it on wake', async () => {
		let fail = true;
		outbox.configureOutbox({
			handler: async () => {
				if (fail) throw new Error('HTTP 500');
			}
		});
		await outbox.enqueue('move', { uuid: 'm' });
		await vi.waitFor(async () => {
			const [t] = await outbox.listTasks();
			expect(t.attempts).toBe(1);
			expect(t.errorMessage).toBe('HTTP 500');
		});
		expect(outbox.queueStates().sync).toBe('retrying');
		fail = false;
		outbox.wakeQueues();
		await vi.waitFor(async () => expect(await outbox.listTasks()).toHaveLength(0), {
			timeout: 3000
		});
	});

	it('removes a pending task on request', async () => {
		outbox.configureOutbox({ handler: () => new Promise(() => undefined) });
		await outbox.enqueue('upload_preference', { key: 'a' }, 'pref:a');
		await outbox.enqueue('upload_preference', { key: 'b' }, 'pref:b');
		const pending = (await outbox.listTasks()).find((t) => t.status === 'PENDING')!;
		await outbox.removeTask(pending.id);
		expect((await outbox.listTasks()).some((t) => t.id === pending.id)).toBe(false);
	});
});
