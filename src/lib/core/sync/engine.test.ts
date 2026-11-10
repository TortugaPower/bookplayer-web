import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, Tier, type LibraryItem, type SyncTask } from '../types';

// The server, the local library and the outbox, faked.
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
		contents: async () => ({ content: [] }),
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
vi.mock('../db', () => ({ getStore: async () => ({}) }));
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
vi.mock('../library/repository', () => ({
	allItems: async () => locals,
	getItemByPath: async (p: string) => locals.find((i) => i.relativePath === p),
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
	configureOutbox: (o: { handler: typeof handler }) => void (handler = o.handler),
	startOutbox: async () => {},
	enqueue: async (job: string, payload: { uuid?: string }) =>
		void enqueued.push(`${job}:${payload.uuid}`)
}));

const { initSync } = await import('./engine');
initSync();

const pass = () => handler({ id: 't', jobType: 'sync_identifiers', payload: {} } as SyncTask);
const item = (uuid: string, path: string, hasLocalFile = true, type = ItemType.BOOK) =>
	({ uuid, relativePath: path, type, hasLocalFile }) as LibraryItem;

beforeEach(() => {
	existingTasks.clear();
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
