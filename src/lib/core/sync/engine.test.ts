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
/** The abort signal the last contents request was sent with. */
let contentsSignal: AbortSignal | undefined;
/** Outbox rows by taskID. */
const storedTasks = new Map<string, Partial<SyncTask>>();
let syncQueue: QueueState = 'running';
/** Each enqueue's payload, in order, next to `enqueued`. */
const payloads: Record<string, unknown>[] = [];
let artwork: Record<string, Blob> = {};
let locals: LibraryItem[] = [];
/** Rows stored together (`putItems`), in order. */
const storedTogether: LibraryItem[] = [];
let unknownToServer: string[] = [];
let unsyncedOnServer: string[] = [];
let statusFail: Error | null = null;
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
		contents: async (_path: string, opts: { signal?: AbortSignal } = {}) => {
			contentsCalls++;
			contentsSignal = opts.signal;
			if (contentsGate) {
				const aborted = new Promise<never>((_, reject) =>
					opts.signal?.addEventListener('abort', () => reject(new Error('aborted')))
				);
				await Promise.race([contentsGate, aborted]);
			}
			if (contentsFail) throw contentsFail;
			return contentsAnswer;
		},
		status: async (uuids: string[]) => {
			statusCalls.push(uuids);
			if (statusFail) throw statusFail;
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
	putItems: async (rows: LibraryItem[]) => void storedTogether.push(...rows),
	childrenOf: async (p: string) =>
		locals.filter((i) => (p ? i.relativePath.startsWith(`${p}/`) : !i.relativePath.includes('/'))),
	descendantsOf: async (p: string) => locals.filter((i) => i.relativePath.startsWith(`${p}/`)),
	deleteItemDeep: async (uuid: string) => {
		const gone = locals.find((i) => i.uuid === uuid);
		locals = locals.filter(
			(i) => i.uuid !== uuid && !(gone && i.relativePath.startsWith(`${gone.relativePath}/`))
		);
		return [];
	},
	rollupPath: async () => []
}));
vi.mock('../library/audio', () => ({ audioOpen: vi.fn() }));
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

const { freshRemoteURL, initSync, queuePositionChange, renewLinks, waitForPlay } =
	await import('./engine');
initSync();

const task = (jobType: string, payload: Record<string, unknown>) =>
	({ id: 't', jobType, payload }) as SyncTask;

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
	statusFail = null;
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

describe('items deleted on another device', () => {
	const fetchRoot = () => handler(task('fetch_contents', { relativePath: '', allowDelete: true }));
	const kept = { ...item('kept', 'kept.m4b', false), synced: true };
	const remove = (...ls: LibraryItem[]) => {
		locals = [kept, ...ls];
		contentsAnswer = { content: [{ ...kept, synced: true }] };
	};

	it('removes a book the server never had the file of (streamed elsewhere), as iOS does', async () => {
		remove({ ...item('streamed', 'Guards.m4b', false), synced: false });
		await fetchRoot();
		expect(locals.map((i) => i.uuid)).toEqual(['kept']);
	});

	it('removes a folder with nothing only on this device, and what it holds', async () => {
		remove(
			{ ...item('folder', 'TEsto', false, ItemType.FOLDER), synced: false },
			{ ...item('inside', 'TEsto/a.m4b', false), synced: false }
		);
		await fetchRoot();
		expect(locals.map((i) => i.uuid)).toEqual(['kept']);
	});

	it('keeps an item still waiting to be registered', async () => {
		remove({ ...item('new', 'new.m4b', false, ItemType.FOLDER), synced: false });
		existingTasks.add('upload_metadata:new');
		await fetchRoot();
		expect(locals.map((i) => i.uuid)).toEqual(['kept', 'new']);
	});

	it('keeps an item the server never had, its registration lost: the weekly pass registers it', async () => {
		remove({ ...item('lost', 'lost.m4b', false), synced: false });
		unknownToServer = ['lost'];
		await fetchRoot();
		expect(locals.map((i) => i.uuid)).toEqual(['kept', 'lost']);
		expect(statusCalls).toEqual([['lost']]);
	});

	it("keeps everything when the server can't be asked", async () => {
		remove({ ...item('streamed', 'Guards.m4b', false), synced: false });
		statusFail = new Error('offline');
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await fetchRoot();
		expect(locals.map((i) => i.uuid)).toEqual(['kept', 'streamed']);
		warn.mockRestore();
	});

	it("doesn't ask the server when nothing is gone", async () => {
		remove();
		await fetchRoot();
		expect(statusCalls).toEqual([]);
	});

	it('keeps a file whose only copy is here, and the folder holding it', async () => {
		remove(
			{ ...item('local', 'local.m4b'), synced: false },
			{ ...item('folder', 'F', false, ItemType.FOLDER), synced: true },
			{ ...item('only', 'F/only.m4b'), synced: false }
		);
		await fetchRoot();
		expect(locals.map((i) => i.uuid)).toEqual(['kept', 'local', 'folder', 'only']);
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

		const stored = await waitForPlay(here);

		expect(stored).toMatchObject({ currentTime: 115, lastPlayDate: 2_000_000, isFinished: false });
		expect(locals[0]).toMatchObject({ currentTime: 115, lastPlayDate: 2_000_000 });
	});

	it('keeps its own spot when the server has nothing newer, the same second included', async () => {
		contentsAnswer = { content: [elsewhere(1000)] };

		const stored = await waitForPlay({ ...here, lastPlayDate: 1_000_400 });

		expect(stored).toMatchObject({ currentTime: 51 });
	});

	it("doesn't ask offline or without a sync plan, and plays from here when the request fails", async () => {
		contentsAnswer = { content: [elsewhere(2000)] };
		vi.stubGlobal('navigator', { onLine: false });
		expect(await waitForPlay(here)).toMatchObject({ currentTime: 51 });
		vi.unstubAllGlobals();
		account = { ...account, tier: Tier.FREE };
		expect(await waitForPlay(here)).toMatchObject({ currentTime: 51 });
		expect(contentsCalls).toBe(0);

		account = { ...account, tier: Tier.PRO };
		contentsFail = new Error('offline');
		expect(await waitForPlay(here)).toMatchObject({ currentTime: 51 });
	});

	it('gives up after 2 s without an answer and drops a later one, as on iOS', async () => {
		vi.useFakeTimers();
		try {
			contentsAnswer = { content: [elsewhere(2000)] };
			let answer = () => {};
			contentsGate = new Promise<void>((resolve) => (answer = resolve));

			const waiting = waitForPlay(here);
			await vi.advanceTimersByTimeAsync(1_999);
			expect(contentsSignal?.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(await waiting).toMatchObject({ currentTime: 51 });
			expect(contentsSignal?.aborted).toBe(true);

			answer();
			await vi.runAllTimersAsync();
			expect(locals[0]).toMatchObject({ currentTime: 51, lastPlayDate: 1_000_000 });
		} finally {
			vi.useRealTimers();
		}
	});

	it("doesn't wait for the root fetch in flight, as on iOS", async () => {
		storedTasks.set('fetch:', { status: 'PENDING' });
		contentsAnswer = { content: [elsewhere(2000)] };

		expect(await waitForPlay(here)).toMatchObject({ currentTime: 115 });
	});
});

describe("a cloud book's link", () => {
	const HOUR = 60 * 60 * 1000;
	const link = (hoursLeft: number, name = 'Book') =>
		`https://library.example/${name}.m4b?Expires=${Math.floor((Date.now() + hoursLeft * HOUR) / 1000)}`;
	const book = (remoteURL: string, currentTime = 0) =>
		({ ...item('b1', 'Book.m4b', false), remoteURL, currentTime }) as LibraryItem;

	it('is used as it is with more than a day left, also one stored since the book was opened', async () => {
		const stored = link(25);
		locals = [book(stored)];
		expect(await freshRemoteURL(book(link(-1)))).toBe(stored);
		expect(contentsCalls).toBe(0);
	});

	it('is renewed with less, and only the link is stored: the place may have moved since', async () => {
		const renewed = link(7 * 24);
		locals = [book(link(23), 4000)];
		contentsAnswer = { content: [{ relativePath: 'Book.m4b', url: renewed }] };
		expect(await freshRemoteURL(book(link(23), 0))).toBe(renewed);
		expect(locals[0]).toMatchObject({ remoteURL: renewed, currentTime: 4000 });
	});

	it("doesn't bring back a book deleted while its link was asked for", async () => {
		contentsAnswer = { content: [{ relativePath: 'Book.m4b', url: link(7 * 24) }] };
		await freshRemoteURL(book(link(-1)));
		expect(locals).toEqual([]);
	});

	it('plays on while it works when the server is slow, and asks again a minute later', async () => {
		vi.useFakeTimers({ now: new Date('2026-01-01') });
		// On the fake clock too: it doesn't drive AbortSignal.timeout.
		const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
			const limit = new AbortController();
			setTimeout(() => limit.abort(), ms);
			return limit.signal;
		});
		try {
			const old = link(23);
			locals = [book(old)];
			contentsGate = new Promise(() => undefined);
			const asking = freshRemoteURL(locals[0]);
			await vi.advanceTimersByTimeAsync(1_999);
			expect(contentsSignal?.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(await asking).toBe(old);
			expect(await freshRemoteURL(locals[0])).toBe(old);
			expect(contentsCalls).toBe(1);

			contentsGate = null;
			const renewed = link(7 * 24);
			contentsAnswer = { content: [{ relativePath: 'Book.m4b', url: renewed }] };
			await vi.advanceTimersByTimeAsync(60_000);
			expect(await freshRemoteURL(locals[0])).toBe(renewed);
		} finally {
			timeout.mockRestore();
			vi.useRealTimers();
		}
	});

	it('fails once it has run out and the server is down', async () => {
		contentsFail = new Error('down');
		await expect(freshRemoteURL(book(link(-1)))).rejects.toThrow('down');
	});

	describe("for a bound book's files", () => {
		const file = (n: number, hoursLeft: number) =>
			({
				...item(`f${n}`, `Volume/${n}.m4b`, false),
				remoteURL: link(hoursLeft, `old ${n}`),
				currentTime: n
			}) as LibraryItem;

		beforeEach(() => void (storedTogether.length = 0));

		it('asks for nothing while every one has more than a day left', async () => {
			locals = [file(1, 25), file(2, 25)];
			await renewLinks('Volume', locals);
			expect(contentsCalls).toBe(0);
		});

		it('renews them all with one listing when one runs out soon', async () => {
			locals = [file(1, 25), file(2, 23)];
			contentsAnswer = {
				content: [1, 2].map((n) => ({
					relativePath: `Volume/${n}.m4b`,
					url: link(7 * 24, `new ${n}`),
					currentTime: 99
				}))
			};
			await renewLinks('Volume', locals);
			expect(contentsCalls).toBe(1);
			expect(storedTogether.map((f) => [f.uuid, f.currentTime])).toEqual([
				['f1', 1],
				['f2', 2]
			]);
			for (const f of storedTogether) expect(f.remoteURL).toContain('new');
		});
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
