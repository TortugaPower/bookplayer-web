/**
 * Durable task outbox. Tasks persist through the Store interface, run per
 * queue in insertion order with every queue running at once, merge per uuid
 * for updates, and pause 300 ms between tasks. RUNNING tasks left over from a
 * previous session reset to PENDING.
 *
 * A failure is classified, as on iOS (SyncFailurePolicy): anything the
 * classifier calls `retry` (network, 5xx, an answer with no error code) is
 * tried again after 5 s, forever. A coded answer can never succeed as sent, so
 * the task parks: alone, or holding its queue, or holding every account queue
 * when the answer is about the account. Parked tasks run again on Retry and
 * at the next launch.
 */
import { getStore } from '../db';
import { uuid } from '../id';
import type { JobType, QueueKey, SyncTask, TaskPause } from '../types';

export type TaskHandler = (task: SyncTask) => Promise<void>;

/** What to do with a failed task. */
export type FailureAction = 'retry' | TaskPause;

/**
 * Thrown by a handler to park its task: it stays listed as failed until the
 * user presses Retry or the app starts again, which retries every parked task
 * once, as iOS does (an upload past its restart budget, a file too large to
 * back up).
 */
export class ParkedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ParkedError';
	}
}

/** Merge into a running task's payload, so state survives a failure or a reload. */
export async function saveTaskPayload(id: string, patch: Record<string, unknown>): Promise<void> {
	const store = await getStore();
	const row = await store.get<SyncTask>('sync_tasks', id);
	if (!row) return;
	await store.put('sync_tasks', { ...row, payload: { ...row.payload, ...patch } });
	await notify();
}

type Listener = (pending: number) => void;
const listeners = new Set<Listener>();
export function onOutboxChange(l: Listener): () => void {
	listeners.add(l);
	return () => listeners.delete(l);
}

const QUEUE_FOR: Record<JobType, QueueKey> = {
	sync_identifiers: 'sync',
	fetch_contents: 'sync',
	upload_metadata: 'sync',
	update: 'sync',
	move: 'sync',
	delete: 'sync',
	delete_shallow: 'sync',
	rename_folder: 'sync',
	set_bookmark: 'sync',
	delete_bookmark: 'sync',
	match_uuids: 'sync',
	upload_file: 'file',
	upload_artwork: 'file',
	download_file: 'file',
	upload_preference: 'preferences',
	fetch_preferences: 'preferences',
	upload_external_resource: 'sync',
	delete_external_resource: 'sync',
	hardcover_auto_match: 'hardcover',
	hardcover_update_status: 'hardcover',
	external_update: 'servers',
	// Needs the account and its plan, as library sync does; nothing in the library waits on it.
	sync_integration: 'preferences'
};

let handler: TaskHandler | null = null;
/** Why a queue may not run now, or null when it may. */
export type GateResult = null | 'signed-out' | 'needs-plan';
let gate: ((queue: QueueKey) => Promise<GateResult>) | null = null;
let classify: ((err: unknown, task: SyncTask) => FailureAction) | null = null;
let onAccountPause: ((task: SyncTask) => void) | null = null;
const running = new Set<QueueKey>();

export const QUEUES: QueueKey[] = ['sync', 'file', 'preferences', 'hardcover', 'servers'];

/** What each queue's worker is doing right now, for the queue view. */
export type QueueState =
	'idle' | 'running' | 'retrying' | 'offline' | 'signed-out' | 'needs-plan' | 'parked';
const queueState: Record<QueueKey, QueueState> = {
	sync: 'idle',
	file: 'idle',
	preferences: 'idle',
	hardcover: 'idle',
	servers: 'idle'
};
/** Wake-ups for workers sleeping through a retry backoff. */
const wakers = new Map<QueueKey, () => void>();

export function queueStates(): Record<QueueKey, QueueState> {
	return { ...queueState };
}

function setState(queue: QueueKey, state: QueueState) {
	if (queueState[queue] === state) return;
	queueState[queue] = state;
	void notify();
}

/** All tasks, each queue in run order. */
export async function listTasks(): Promise<SyncTask[]> {
	const rows = await (await getStore()).getAll<SyncTask>('sync_tasks');
	return rows.sort(
		(a, b) => QUEUES.indexOf(a.queueKey) - QUEUES.indexOf(b.queueKey) || a.position - b.position
	);
}

/**
 * Drop a pending or parked task. A running one finishes first. Removing the
 * task that held a queue (or every account queue) starts them again.
 */
export async function removeTask(id: string): Promise<void> {
	const store = await getStore();
	const t = await store.get<SyncTask>('sync_tasks', id);
	if (!t || t.status === 'RUNNING') return;
	await store.delete('sync_tasks', id);
	await notify();
	for (const q of QUEUES) void kick(q);
}

/** Skip any retry backoff, un-park failed tasks, and start every queue that has work. */
export function wakeQueues(): void {
	void (async () => {
		const store = await getStore();
		const parked = await store.getByIndex<SyncTask>('sync_tasks', 'status', 'FAILED');
		await store.putMany(
			'sync_tasks',
			parked.map((t) => ({ ...t, status: 'PENDING' as const, pause: undefined }))
		);
		for (const w of wakers.values()) w();
		for (const q of QUEUES) void kick(q);
	})();
}
let counter = 0;

export function configureOutbox(opts: {
	handler: TaskHandler;
	/** Why a queue may not run now (signed out, no plan for it), or null. */
	gate?: (queue: QueueKey) => Promise<GateResult>;
	/** How a failure is handled. Without one, everything but ParkedError retries. */
	classify?: (err: unknown, task: SyncTask) => FailureAction;
	/** A task parked every account queue: check the account. */
	onAccountPause?: (task: SyncTask) => void;
}): void {
	handler = opts.handler;
	gate = opts.gate ?? null;
	classify = opts.classify ?? null;
	onAccountPause = opts.onAccountPause ?? null;
}

async function notify() {
	const n = await pendingCount();
	for (const l of listeners) l(n);
}

export async function pendingCount(): Promise<number> {
	const store = await getStore();
	return (
		(await store.countByIndex('sync_tasks', 'status', 'PENDING')) +
		(await store.countByIndex('sync_tasks', 'status', 'RUNNING'))
	);
}

export async function hasActiveTasks(queue: QueueKey = 'sync'): Promise<boolean> {
	const rows = await (await getStore()).getByIndex<SyncTask>('sync_tasks', 'queueKey', queue);
	return rows.some((t) => t.status === 'PENDING' || t.status === 'RUNNING');
}

/** Whether a task with this id is queued, running or parked. */
export async function hasTask(taskID: string): Promise<boolean> {
	const store = await getStore();
	return !!(await store.getOneByIndex<SyncTask>('sync_tasks', 'taskID', taskID));
}

/**
 * Enqueue a task. `taskID` dedups: an existing PENDING task with the same id
 * takes the new job type (a delete queued behind its own pending set is a
 * delete) and has its payload merged, later fields winning, or through
 * `mergePayload` when a field needs combining rather than replacing.
 *
 * Calls run one at a time. Each reads the queue, then writes, and two that
 * overlapped (the save on pause during the 10 s save while playing) both found
 * no task and added one: the taskID index refused the second, and its update
 * was lost.
 */
export function enqueue(
	jobType: JobType,
	payload: Record<string, unknown>,
	taskID?: string,
	mergePayload?: (
		before: Record<string, unknown>,
		after: Record<string, unknown>
	) => Record<string, unknown>
): Promise<SyncTask> {
	const run = enqueueing.then(() => enqueueNow(jobType, payload, taskID, mergePayload));
	enqueueing = run.catch(() => undefined);
	return run;
}
let enqueueing: Promise<unknown> = Promise.resolve();

async function enqueueNow(
	jobType: JobType,
	payload: Record<string, unknown>,
	taskID?: string,
	mergePayload?: (
		before: Record<string, unknown>,
		after: Record<string, unknown>
	) => Record<string, unknown>
): Promise<SyncTask> {
	const store = await getStore();
	const id = taskID ?? `${jobType}:${uuid()}`;
	const find = (key: string) => store.getOneByIndex<SyncTask>('sync_tasks', 'taskID', key);
	// A pending task takes the new data. So does one parked holding its queue or
	// the account: the data waits in it, still parked, rather than replacing it
	// and lifting the hold (a playing book re-queues its update every 10 s).
	const takes = (t: SyncTask) =>
		t.status === 'PENDING' || (t.status === 'FAILED' && !!t.pause && t.pause !== 'task');
	const merge = (into: SyncTask): SyncTask => ({
		...into,
		jobType,
		payload: mergePayload ? mergePayload(into.payload, payload) : { ...into.payload, ...payload }
	});
	// While a task runs, what comes after it waits in ONE follow-up, merged as it
	// comes, as Android merges into its pending task. It can outlive the running
	// task, so it's looked for either way.
	const followUp = `${id}:next`;
	const existing = await find(id);
	let task: SyncTask;
	if (existing && takes(existing)) {
		task = merge(existing);
	} else if (!existing || existing.status === 'RUNNING') {
		const next = await find(followUp);
		if (next && takes(next)) task = merge(next);
		else {
			// A running follow-up is left alone (its id doesn't clash with `id`).
			if (next && next.status !== 'RUNNING') await store.delete('sync_tasks', next.id);
			task = makeTask(jobType, payload, existing ? followUp : id);
		}
	} else {
		await store.delete('sync_tasks', existing.id);
		task = makeTask(jobType, payload, id);
	}
	await store.put('sync_tasks', task);
	await notify();
	void kick(task.queueKey);
	return task;
}

function makeTask(jobType: JobType, payload: Record<string, unknown>, taskID: string): SyncTask {
	return {
		id: uuid(),
		taskID,
		queueKey: QUEUE_FOR[jobType],
		jobType,
		position: Date.now() * 1000 + (counter++ % 1000),
		payload,
		status: 'PENDING',
		createdAt: Date.now(),
		errorMessage: null,
		attempts: 0
	};
}

/** Repoint tasks whose payload targets `oldUuid` to `newUuid`. */
export async function repointTasks(oldUuid: string, newUuid: string): Promise<void> {
	const store = await getStore();
	const changed: SyncTask[] = [];
	for (const t of await store.getAll<SyncTask>('sync_tasks')) {
		if (t.status !== 'PENDING') continue;
		const json = JSON.stringify(t.payload);
		if (!json.includes(oldUuid)) continue;
		changed.push({ ...t, payload: JSON.parse(json.split(oldUuid).join(newUuid)) });
	}
	await store.putMany('sync_tasks', changed);
}

/** Queues whose work belongs to other services, not the BookPlayer account. */
export const ACCOUNTLESS_QUEUES: QueueKey[] = ['hardcover', 'servers'];

/** Drop the account's tasks on sign-out. Hardcover and media-server work stays. */
export async function clearOutbox(): Promise<void> {
	await clearQueues(QUEUES.filter((q) => !ACCOUNTLESS_QUEUES.includes(q)));
}

/** Drop every task in these queues (a plan that no longer covers them). */
export async function clearQueues(queues: QueueKey[]): Promise<void> {
	const store = await getStore();
	for (const q of queues) await store.deleteByIndex('sync_tasks', 'queueKey', q);
	await notify();
}

/** Drop one task, whatever its state, and let the queues it held move on. */
export async function dropTask(id: string): Promise<void> {
	await (await getStore()).delete('sync_tasks', id);
	await notify();
	for (const q of QUEUES) void kick(q);
}

/**
 * Reset RUNNING leftovers, give parked tasks another try (once per launch, as
 * on iOS), and start a worker for every queue with pending work.
 */
export async function startOutbox(): Promise<void> {
	const store = await getStore();
	const stuck = [
		...(await store.getByIndex<SyncTask>('sync_tasks', 'status', 'RUNNING')),
		...(await store.getByIndex<SyncTask>('sync_tasks', 'status', 'FAILED'))
	];
	await store.putMany(
		'sync_tasks',
		stuck.map((t) => ({ ...t, status: 'PENDING' as const, pause: undefined }))
	);
	for (const q of QUEUES) void kick(q);
	if (typeof window !== 'undefined') {
		window.addEventListener('online', () => {
			for (const q of QUEUES) void kick(q);
		});
	}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Whether a parked task holds this queue: one of its own, or one that holds the account. */
async function held(queue: QueueKey): Promise<boolean> {
	const parked = await (await getStore()).getByIndex<SyncTask>('sync_tasks', 'status', 'FAILED');
	return parked.some(
		(t) =>
			(t.pause === 'queue' && t.queueKey === queue) ||
			(t.pause === 'account' && !ACCOUNTLESS_QUEUES.includes(queue))
	);
}

async function nextPending(queue: QueueKey): Promise<SyncTask | undefined> {
	const rows = await (await getStore()).getByIndex<SyncTask>('sync_tasks', 'queueKey', queue);
	return rows.filter((t) => t.status === 'PENDING').sort((a, b) => a.position - b.position)[0];
}

async function kick(queue: QueueKey): Promise<void> {
	if (running.has(queue) || !handler) return;
	running.add(queue);
	try {
		for (;;) {
			if (typeof navigator !== 'undefined' && navigator.onLine === false) {
				setState(queue, 'offline');
				break;
			}
			const closed = gate ? await gate(queue) : null;
			if (closed) {
				setState(queue, closed);
				break;
			}
			if (await held(queue)) {
				setState(queue, 'parked');
				break;
			}
			const task = await nextPending(queue);
			if (!task) {
				setState(queue, 'idle');
				break;
			}
			const store = await getStore();
			await store.put('sync_tasks', { ...task, status: 'RUNNING' });
			queueState[queue] = 'running';
			await notify();
			try {
				await handler(task);
				await store.delete('sync_tasks', task.id);
				localStorage.setItem('bookplayer.lastSync', String(Date.now()));
				await notify();
				await sleep(300);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				console.warn(`[outbox] ${task.jobType} failed: ${message}`);
				// The handler may have saved state into the payload while running: keep it.
				const latest = (await store.get<SyncTask>('sync_tasks', task.id)) ?? task;
				const action: FailureAction =
					err instanceof ParkedError ? 'task' : (classify?.(err, task) ?? 'retry');
				if (action !== 'retry') {
					const parked: SyncTask = {
						...latest,
						status: 'FAILED',
						errorMessage: message,
						attempts: task.attempts + 1,
						pause: action
					};
					await store.put('sync_tasks', parked);
					await notify();
					if (action === 'account') onAccountPause?.(parked);
					continue;
				}
				await store.put('sync_tasks', {
					...latest,
					status: 'PENDING',
					errorMessage: message,
					attempts: task.attempts + 1
				});
				queueState[queue] = 'retrying';
				await notify();
				await new Promise<void>((resolve) => {
					const timer = setTimeout(resolve, 5000);
					wakers.set(queue, () => {
						clearTimeout(timer);
						resolve();
					});
				});
				wakers.delete(queue);
				if (typeof navigator !== 'undefined' && navigator.onLine === false) {
					setState(queue, 'offline');
					break;
				}
			}
		}
	} finally {
		running.delete(queue);
	}
}
