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

const { initSync } = await import('./engine');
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
