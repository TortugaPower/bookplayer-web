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

	it('turns a pending set into a delete when the delete follows it', async () => {
		await outbox.enqueue('set_bookmark', { uuid: 'b', active: true }, 'bookmark:1');
		await outbox.enqueue('delete_bookmark', { uuid: 'b', active: false }, 'bookmark:1');
		const tasks = await outbox.listTasks();
		expect(tasks).toHaveLength(1);
		expect(tasks[0]).toMatchObject({ jobType: 'delete_bookmark', payload: { active: false } });
	});

	it('combines payloads through mergePayload', async () => {
		const merge = (a: Record<string, unknown>, b: Record<string, unknown>) => ({
			items: { ...(a.items as object), ...(b.items as object) }
		});
		await outbox.enqueue('match_uuids', { items: { a: '1' } }, 'match_uuids', merge);
		await outbox.enqueue('match_uuids', { items: { b: '2' } }, 'match_uuids', merge);
		const [t] = await outbox.listTasks();
		expect(t.payload.items).toEqual({ a: '1', b: '2' });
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

	it('parks a task that classifies as one, and runs the rest of its queue', async () => {
		const seen: string[] = [];
		outbox.configureOutbox({
			handler: async (t) => {
				if (t.payload.uuid === 'bad') throw new Error('item_not_found');
				seen.push(String(t.payload.uuid));
			},
			classify: () => 'task'
		});
		await outbox.enqueue('update', { uuid: 'bad' }, 'update:bad');
		await outbox.enqueue('update', { uuid: 'ok' }, 'update:ok');
		await vi.waitFor(() => expect(seen).toEqual(['ok']), { timeout: 3000 });
		const [t] = await outbox.listTasks();
		expect(t).toMatchObject({ status: 'FAILED', pause: 'task' });
	});

	it('holds the queue behind a parked structural task until Retry', async () => {
		let fail = true;
		const seen: string[] = [];
		outbox.configureOutbox({
			handler: async (t) => {
				if (fail && t.payload.uuid === 'm') throw new Error('item_not_found');
				seen.push(String(t.payload.uuid));
			},
			classify: () => 'queue'
		});
		await outbox.enqueue('move', { uuid: 'm' });
		await outbox.enqueue('update', { uuid: 'after' }, 'update:after');
		await vi.waitFor(() => expect(outbox.queueStates().sync).toBe('parked'), { timeout: 3000 });
		expect(seen).toEqual([]);
		fail = false;
		outbox.wakeQueues();
		await vi.waitFor(() => expect(seen).toEqual(['m', 'after']), { timeout: 3000 });
	});

	it('holds every account queue on an account answer, and reports it once', async () => {
		const paused: string[] = [];
		const seen: string[] = [];
		outbox.configureOutbox({
			handler: async (t) => {
				if (t.payload.uuid === 'u') throw new Error('not_subscribed');
				seen.push(String(t.payload.uuid));
			},
			classify: () => 'account',
			onAccountPause: (t) => void paused.push(String(t.payload.uuid))
		});
		await outbox.enqueue('update', { uuid: 'u' }, 'update:u');
		await vi.waitFor(() => expect(paused).toEqual(['u']), { timeout: 3000 });
		await outbox.enqueue('upload_preference', { uuid: 'p' }, 'pref:p');
		await vi.waitFor(() => expect(outbox.queueStates().preferences).toBe('parked'), {
			timeout: 3000
		});
		expect(seen).toEqual([]);
	});

	it('starts the queue again when the task holding it is removed', async () => {
		const seen: string[] = [];
		outbox.configureOutbox({
			handler: async (t) => {
				if (t.payload.uuid === 'm') throw new Error('item_not_found');
				seen.push(String(t.payload.uuid));
			},
			classify: () => 'queue'
		});
		const stuck = await outbox.enqueue('move', { uuid: 'm' });
		await outbox.enqueue('update', { uuid: 'next' }, 'update:next');
		await vi.waitFor(() => expect(outbox.queueStates().sync).toBe('parked'), { timeout: 3000 });
		await outbox.removeTask(stuck.id);
		await vi.waitFor(() => expect(seen).toEqual(['next']), { timeout: 3000 });
	});

	it('keeps a hold when the parked task is queued again', async () => {
		const paused: string[] = [];
		outbox.configureOutbox({
			handler: async () => {
				throw new Error('not_subscribed');
			},
			classify: () => 'account',
			onAccountPause: (t) => void paused.push(String(t.payload.currentTime))
		});
		await outbox.enqueue('update', { uuid: 'u', currentTime: 1 }, 'update:u');
		await vi.waitFor(() => expect(paused).toEqual(['1']), { timeout: 3000 });
		await outbox.enqueue('update', { uuid: 'u', currentTime: 2 }, 'update:u');
		const [t] = await outbox.listTasks();
		expect(t).toMatchObject({ status: 'FAILED', pause: 'account', payload: { currentTime: 2 } });
		await new Promise((r) => setTimeout(r, 400));
		expect(paused).toEqual(['1']);
	});

	it('stops a queue the gate closes, saying why', async () => {
		outbox.configureOutbox({
			handler: async () => {},
			gate: async () => 'needs-plan'
		});
		await outbox.enqueue('update', { uuid: 'x' }, 'update:x');
		await vi.waitFor(() => expect(outbox.queueStates().sync).toBe('needs-plan'));
		expect(await outbox.listTasks()).toHaveLength(1);
	});

	it('gives parked tasks another try at launch', async () => {
		rows.set('p', {
			id: 'p',
			taskID: 'update:p',
			queueKey: 'sync',
			jobType: 'update',
			position: 1,
			payload: { uuid: 'p' },
			status: 'FAILED',
			pause: 'queue',
			createdAt: 0,
			errorMessage: 'x',
			attempts: 1
		});
		const seen: string[] = [];
		outbox.configureOutbox({ handler: async (t) => void seen.push(String(t.payload.uuid)) });
		await outbox.startOutbox();
		await vi.waitFor(() => expect(seen).toEqual(['p']), { timeout: 3000 });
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

describe('queueing the same task again', () => {
	it('keeps both changes when two arrive at once: one task, the later data', async () => {
		outbox.configureOutbox({ handler: async () => {}, gate: async () => 'needs-plan' });
		await Promise.all([
			outbox.enqueue('update', { uuid: 'c', currentTime: 1 }, 'update:c'),
			outbox.enqueue('update', { uuid: 'c', currentTime: 2 }, 'update:c')
		]);
		const tasks = await outbox.listTasks();
		expect(tasks).toHaveLength(1);
		expect(tasks[0].payload.currentTime).toBe(2);
	});

	it('merges what comes while it runs into one follow-up, as Android does', async () => {
		const finishers: (() => void)[] = [];
		outbox.configureOutbox({
			handler: () => new Promise<void>((resolve) => void finishers.push(resolve))
		});
		await outbox.enqueue('update', { uuid: 'r', currentTime: 1 }, 'update:r');
		await vi.waitFor(() => expect(finishers).toHaveLength(1), { timeout: 3000 });
		for (const t of [5, 9])
			await outbox.enqueue('update', { uuid: 'r', currentTime: t }, 'update:r');

		const tasks = await outbox.listTasks();
		expect(tasks).toHaveLength(2);
		expect(tasks.find((t) => t.status === 'PENDING')?.payload.currentTime).toBe(9);

		// The running one finishes; a change made now still joins the waiting follow-up.
		finishers[0]();
		await vi.waitFor(() => expect(finishers).toHaveLength(2), { timeout: 3000 });
		finishers[1]();
		await vi.waitFor(async () => expect(await outbox.listTasks()).toHaveLength(0), {
			timeout: 3000
		});
	});

	it('leaves a running follow-up alone and queues the change beside it', async () => {
		outbox.configureOutbox({ handler: async () => {}, gate: async () => 'needs-plan' });
		rows.set('running', {
			id: 'running',
			taskID: 'update:g:next',
			queueKey: 'sync',
			jobType: 'update',
			position: 1,
			payload: { uuid: 'g', currentTime: 3 },
			status: 'RUNNING',
			createdAt: 1,
			errorMessage: null,
			attempts: 0
		});
		await outbox.enqueue('update', { uuid: 'g', currentTime: 8 }, 'update:g');
		const tasks = await outbox.listTasks();
		expect(tasks.find((t) => t.taskID === 'update:g:next')).toMatchObject({ status: 'RUNNING' });
		expect(tasks.find((t) => t.taskID === 'update:g')).toMatchObject({
			payload: { currentTime: 8 }
		});
	});

	it('a follow-up the running task left behind still takes new data', async () => {
		outbox.configureOutbox({ handler: async () => {}, gate: async () => 'needs-plan' });
		rows.set('left', {
			id: 'left',
			taskID: 'update:f:next',
			queueKey: 'sync',
			jobType: 'update',
			position: 1,
			payload: { uuid: 'f', currentTime: 3 },
			status: 'PENDING',
			createdAt: 1,
			errorMessage: null,
			attempts: 0
		});
		await outbox.enqueue('update', { uuid: 'f', currentTime: 7 }, 'update:f');
		const tasks = await outbox.listTasks();
		expect(tasks).toHaveLength(1);
		expect(tasks[0]).toMatchObject({ taskID: 'update:f:next', payload: { currentTime: 7 } });
	});
});
