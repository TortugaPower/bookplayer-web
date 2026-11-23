import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { ItemType, Tier, type LibraryItem, type SyncTask } from '../types';
import type { QueueState } from './outbox';

// The server, the local library and the outbox, faked.
let putExternal: (body: unknown) => Promise<unknown> = async () => ({});
let contentsAnswer: { content: unknown[]; lastItemPlayed?: unknown } = { content: [] };
let contentsFail: Error | null = null;
/** Holds the server's answer until released, for an answer slower than the play's wait. */
let contentsGate: Promise<void> | null = null;
let contentsCalls = 0;
/** Outbox rows by taskID, as the root-fetch wait reads them. */
const storedTasks = new Map<string, Partial<SyncTask>>();
let syncQueue: QueueState = 'running';
/** Each enqueue's payload, in order, next to `enqueued`. */
const payloads: Record<string, unknown>[] = [];
let artwork: Record<string, Blob> = {};
let locals: LibraryItem[] = [];
let unknownToServer: string[] = [];
let unsyncedOnServer: string[] = [];
const statusCalls: string[][] = [];
const matched: Record<string, string>[] = [];
let links: Record<string, { libraryItemUuid: string }[]> = {};
let account = { id: 'a1', email: 'a@b.c', tier: Tier.PRO, revenuecatId: null };
const enqueued: string[] = [];
let handler: (task: SyncTask) => Promise<void>;
const storage = new Map<string, string>();

vi.mock('$env/static/public', () => ({
	PUBLIC_API_BASE_URL: '',
	PUBLIC_WEB_APP_URL: '',
	PUBLIC_REVENUECAT_API_KEY: ''
}));
vi.mock('../api/library', () => ({
	libraryApi: {
		putExternal: (body: unknown) => putExternal(body),
		uploadMetadata: async () => ({}),
		contents: async () => {
			contentsCalls++;
			if (contentsGate) await contentsGate;
			if (contentsFail) throw contentsFail;
			return contentsAnswer;
		},
		status: async (uuids: string[]) => {
			statusCalls.push(uuids);
			return {
				unknown: uuids.filter((u) => unknownToServer.includes(u)),
				unsynced: uuids.filter((u) => unsyncedOnServer.includes(u))
			};
		},
		matchUuids: async (items: Record<string, string>) => {
			matched.push(items);
			return {};
		}
	},
	preferencesApi: {}
}));
vi.mock('../auth/session', () => ({ loadAccount: async () => account }));
vi.mock('../db', () => ({
	getStore: async () => ({
		getOneByIndex: async (_store: string, _index: string, taskID: string) => storedTasks.get(taskID)
	})
}));
vi.mock('../settings', () => ({
	decodeSort: vi.fn(),
	encodeSort: vi.fn(),
	getSort: vi.fn(),
	setSort: vi.fn(),
	sortKeyFor: vi.fn()
}));
vi.mock('../integrations/external', () => ({
	mergeResourcesFromWire: vi.fn(),
	resourcesOf: async (uuid: string) => links[uuid] ?? [],
	queueResourceUpload: async (r: { libraryItemUuid: string }) =>
		void enqueued.push(`upload_external_resource:${r.libraryItemUuid}`)
}));
vi.mock('../library/repository', async (actual) => ({
	mergeFromWire: (await actual<typeof import('../library/repository')>()).mergeFromWire,
	toProgressWire: (await actual<typeof import('../library/repository')>()).toProgressWire,
	putItem: async (i: LibraryItem) =>
		void (locals = [...locals.filter((l) => l.uuid !== i.uuid), i]),
	allItems: async () => locals,
	getItem: async (uuid: string) => locals.find((i) => i.uuid === uuid),
	getItemByPath: async (p: string) => locals.find((i) => i.relativePath === p),
	getArtwork: async (uuid: string) => artwork[uuid],
	bookmarksOf: async () => [],
	toWire: (i: LibraryItem) => i,
	putItems: async () => {},
	childrenOf: async () => [],
	rollupPath: async () => []
}));
vi.mock('../library/audio', () => ({ audioRead: vi.fn() }));
vi.mock('./multipart', () => ({ runUpload: vi.fn() }));
/** taskIDs the outbox already holds (queued, running or parked). */
const existingTasks = new Set<string>();
vi.mock('./outbox', async (actual) => ({
	...(await actual<typeof import('./outbox')>()),
	hasTask: async (taskID: string) => existingTasks.has(taskID),
	queueStates: () => ({ sync: syncQueue }),
	configureOutbox: (o: { handler: typeof handler }) => void (handler = o.handler),
	startOutbox: async () => {},
	enqueue: async (job: string, payload: { uuid?: string }) => {
		enqueued.push(`${job}:${payload.uuid}`);
		payloads.push(payload);
	}
}));

const { initSync, onSyncEvent, queuePositionChange, waitForPlay, waitForSyncInProgress } =
	await import('./engine');
initSync();

const task = (jobType: string, payload: Record<string, unknown>) =>
	({ id: 't', jobType, payload }) as SyncTask;
const fetchRoot = () => handler(task('fetch_contents', { relativePath: '' }));
/** Lets pending promise callbacks run. */
const settle = () => new Promise((r) => setTimeout(r, 0));

const pass = () => handler({ id: 't', jobType: 'sync_identifiers', payload: {} } as SyncTask);
const item = (uuid: string, path: string, hasLocalFile = true, type = ItemType.BOOK) =>
	({ uuid, relativePath: path, type, hasLocalFile }) as LibraryItem;

beforeEach(() => {
	existingTasks.clear();
	storedTasks.clear();
	syncQueue = 'running';
	contentsAnswer = { content: [] };
	contentsFail = null;
	contentsGate = null;
	contentsCalls = 0;
	putExternal = async () => ({});
	payloads.length = 0;
	artwork = {};
	locals = [];
	unknownToServer = [];
	unsyncedOnServer = [];
	statusCalls.length = 0;
	matched.length = 0;
	enqueued.length = 0;
	links = {};
	account = { ...account, tier: Tier.PRO };
	storage.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, v)
	});
});

describe('the missing-items pass', () => {
	it('asks about every local item and registers only what the server never saw', async () => {
		locals = [item('known', 'a.m4b'), item('new', 'b.m4b')];
		unknownToServer = ['new'];
		await pass();
		expect(statusCalls).toEqual([['known', 'new']]);
		expect(enqueued).toEqual(['upload_metadata:new']);
	});

	it('matches uuids first, then registers parents before children, with their links', async () => {
		locals = [item('child', 'Folder/b.m4b'), item('folder', 'Folder', false, ItemType.FOLDER)];
		unknownToServer = ['child', 'folder'];
		links = { child: [{ libraryItemUuid: 'child' }] };
		await pass();
		expect(matched).toEqual([{ 'Folder/b.m4b': 'child', Folder: 'folder' }]);
		expect(enqueued).toEqual([
			'upload_metadata:folder',
			'upload_metadata:child',
			'upload_external_resource:child'
		]);
	});

	it('leaves a book deleted elsewhere alone: the server still knows its uuid', async () => {
		locals = [item('deleted-elsewhere', 'x.m4b', false)];
		await pass();
		expect(enqueued).toEqual([]);
	});

	it('uploads files the server lacks on Pro, and not on Lite', async () => {
		locals = [item('nofile', 'a.m4b'), item('streamed', 's.m4b', false)];
		unsyncedOnServer = ['nofile', 'streamed'];
		await pass();
		expect(enqueued).toEqual(['upload_file:nofile']);
		enqueued.length = 0;
		account = { ...account, tier: Tier.LITE };
		await pass();
		expect(enqueued).toEqual([]);
	});

	it('leaves a book alone while its upload is queued or running', async () => {
		locals = [item('uploading', 'u.m4b')];
		unsyncedOnServer = ['uploading'];
		existingTasks.add('upload_file:uploading');
		await pass();
		expect(enqueued).toEqual([]);
	});

	it('records when it ran, for the weekly repeat', async () => {
		await pass();
		expect(Number(storage.get('bookplayer.missingItemsPass'))).toBeGreaterThan(0);
	});
});

describe('a streamed book', () => {
	it('is registered without a file when the server never saw it, then its link', async () => {
		locals = [item('streamed', 'Jellyfin/s.m4b', false)];
		unknownToServer = ['streamed'];
		links = { streamed: [{ libraryItemUuid: 'streamed' }] };
		await pass();
		expect(enqueued).toEqual(['upload_metadata:streamed', 'upload_external_resource:streamed']);
		expect(payloads[0]).toMatchObject({ withFile: false });
	});
});

describe('link upload', () => {
	it('sends the link as is', async () => {
		const sent: unknown[] = [];
		putExternal = async (body) => void sent.push(body);
		const payload = { uuid: 'b1', providerName: 'jellyfin', providerId: 'j1' };
		await handler(task('upload_external_resource', payload));
		expect(sent).toEqual([payload]);
	});

	it('lets a failure through so the outbox retries', async () => {
		putExternal = () => Promise.reject(new ApiError(500, null, 'boom', null));
		await expect(handler(task('upload_external_resource', { uuid: 'b1' }))).rejects.toThrow('boom');
	});
});

describe('registering a book', () => {
	const register = () =>
		handler(task('upload_metadata', { uuid: 'b1', withFile: true, withArtwork: true }));

	beforeEach(() => {
		locals = [item('b1', 'b.m4b')];
		artwork = { b1: new Blob() };
	});

	it('queues its file and cover on Pro', async () => {
		await register();
		expect(enqueued).toEqual(['upload_file:b1', 'upload_artwork:b1']);
	});

	it('queues neither once the plan went from Pro to Lite after it was queued', async () => {
		account = { ...account, tier: Tier.LITE };
		await register();
		expect(enqueued).toEqual([]);
	});
});

describe('a play waiting on the library fetch', () => {
	it('goes at once with no root fetch queued', async () => {
		expect(await waitForSyncInProgress()).toBe(false);
	});

	it('waits for the root fetch in flight, then goes', async () => {
		storedTasks.set('fetch:', { status: 'PENDING' });
		let done = false;
		const waiting = waitForSyncInProgress().then((waited) => ((done = true), waited));
		await settle();
		expect(done).toBe(false);
		await fetchRoot();
		expect(await waiting).toBe(true);
	});

	it('goes once the fetch fails, as on iOS', async () => {
		storedTasks.set('fetch:', { status: 'RUNNING' });
		const waiting = waitForSyncInProgress();
		contentsFail = new Error('offline');
		await expect(fetchRoot()).rejects.toThrow();
		expect(await waiting).toBe(true);
	});

	it("doesn't wait for a fetch the queue can't run now", async () => {
		storedTasks.set('fetch:', { status: 'PENDING' });
		for (const state of ['offline', 'needs-plan', 'parked', 'retrying', 'signed-out'] as const) {
			syncQueue = state;
			expect(await waitForSyncInProgress()).toBe(false);
		}
	});

	it("doesn't wait for a parked fetch", async () => {
		storedTasks.set('fetch:', { status: 'FAILED' });
		expect(await waitForSyncInProgress()).toBe(false);
	});

	it('waits for the resume the fetch started, too', async () => {
		storedTasks.set('fetch:', { status: 'PENDING' });
		contentsAnswer = { content: [], lastItemPlayed: { relativePath: 'b.m4b' } };
		let finishResume = () => {};
		const off = onSyncEvent(
			(event) =>
				new Promise<void>((resolve) => {
					if (event === 'lastPlayed') finishResume = resolve;
					else resolve();
				})
		);
		let done = false;
		const waiting = waitForSyncInProgress().then(() => (done = true));
		await fetchRoot();
		await settle();
		expect(done).toBe(false);
		finishResume();
		await waiting;
		expect(done).toBe(true);
		off();
	});
});

describe('a play asking the server about its book', () => {
	// Played here at second 1000, at 51 s; another device played it at second 2000, to 115 s.
	const here = {
		...item('b1', 'Resume test A.m4a'),
		duration: 240,
		currentTime: 51,
		percentCompleted: 0.21,
		isFinished: false,
		lastPlayDate: 1_000_000
	} as LibraryItem;
	const elsewhere = (playedAt: number) => ({
		uuid: 'b1',
		relativePath: 'Resume test A.m4a',
		type: ItemType.BOOK,
		duration: 240,
		currentTime: 115,
		percentCompleted: 48,
		isFinished: false,
		lastPlayDateTimestamp: playedAt
	});
	const noLate = () => {
		throw new Error('no late answer expected');
	};

	beforeEach(() => {
		locals = [here];
		vi.unstubAllGlobals();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => storage.get(k) ?? null,
			setItem: (k: string, v: string) => void storage.set(k, v)
		});
	});

	it('starts from a newer play on another device, and keeps it', async () => {
		contentsAnswer = { content: [elsewhere(2000)] };

		const stored = await waitForPlay(here, noLate);

		expect(stored).toMatchObject({ currentTime: 115, lastPlayDate: 2_000_000, isFinished: false });
		expect(locals[0]).toMatchObject({ currentTime: 115, lastPlayDate: 2_000_000 });
	});

	it('keeps its own spot when the server has nothing newer, the same second included', async () => {
		contentsAnswer = { content: [elsewhere(1000)] };

		const stored = await waitForPlay({ ...here, lastPlayDate: 1_000_400 }, noLate);

		expect(stored).toMatchObject({ currentTime: 51 });
	});

	it("doesn't ask offline or without a sync plan, and plays from here when the request fails", async () => {
		contentsAnswer = { content: [elsewhere(2000)] };
		vi.stubGlobal('navigator', { onLine: false });
		expect(await waitForPlay(here, noLate)).toMatchObject({ currentTime: 51 });
		vi.unstubAllGlobals();
		account = { ...account, tier: Tier.FREE };
		expect(await waitForPlay(here, noLate)).toMatchObject({ currentTime: 51 });
		expect(contentsCalls).toBe(0);

		account = { ...account, tier: Tier.PRO };
		contentsFail = new Error('offline');
		expect(await waitForPlay(here, noLate)).toMatchObject({ currentTime: 51 });
	});

	it('moves the book when the answer comes after the wait', async () => {
		vi.useFakeTimers();
		try {
			contentsAnswer = { content: [elsewhere(2000)] };
			let answer = () => {};
			contentsGate = new Promise<void>((resolve) => (answer = resolve));
			const late = vi.fn();

			const waiting = waitForPlay(here, late);
			await vi.advanceTimersByTimeAsync(1_500);
			expect(await waiting).toMatchObject({ currentTime: 51 });
			expect(late).not.toHaveBeenCalled();

			answer();
			await vi.runAllTimersAsync();
			expect(late).toHaveBeenCalledWith(expect.objectContaining({ currentTime: 115 }));
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('marking finished or going back to the start', () => {
	it('sends the position without a play time, as iOS and Android do', async () => {
		await queuePositionChange({
			...item('b1', 'Resume test A.m4a'),
			currentTime: 0,
			percentCompleted: 0,
			isFinished: false,
			lastPlayDate: 1_000_000
		} as LibraryItem);

		expect(payloads.at(-1)).toMatchObject({ uuid: 'b1', currentTime: 0, isFinished: false });
		expect(payloads.at(-1)).not.toHaveProperty('lastPlayDateTimestamp');
	});
});
