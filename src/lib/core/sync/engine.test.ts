import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { ItemType, Tier, type LibraryItem, type SyncTask } from '../types';

// The server, the local library and the outbox, faked.
let putExternal: (body: unknown) => Promise<unknown>;
/** Uuids the server has never seen, active or deleted. */
let unknownToServer: string[] = [];
const statusCalls: string[][] = [];
let serverKeys: string[] = [];
let locals: LibraryItem[] = [];
let resources: { libraryItemUuid: string; providerName: string; syncStatus: string }[] = [];
const account = { id: 'a1', email: 'a@b.c', tier: Tier.PRO, revenuecatId: null };
const enqueued: string[] = [];
let handler: (task: SyncTask) => Promise<void>;

vi.mock('$env/static/public', () => ({
	PUBLIC_API_BASE_URL: '',
	PUBLIC_WEB_APP_URL: '',
	PUBLIC_REVENUECAT_API_KEY: ''
}));
vi.mock('../api/library', () => ({
	libraryApi: {
		putExternal: (body: unknown) => putExternal(body),
		keys: async () => serverKeys,
		contents: async () => ({ content: [] }),
		status: async (uuids: string[]) => {
			statusCalls.push(uuids);
			return { unknown: uuids.filter((u) => unknownToServer.includes(u)), unsynced: [] };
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
	allResources: async () => resources,
	mergeResourcesFromWire: vi.fn(),
	queueResourceUpload: async (r: { libraryItemUuid: string }) =>
		void enqueued.push(`upload_external_resource:${r.libraryItemUuid}`)
}));
vi.mock('../library/repository', () => ({
	allItems: async () => locals,
	putItems: async () => {},
	childrenOf: async () => [],
	rollupPath: async () => {}
}));
vi.mock('../library/audio', () => ({ audioRead: vi.fn() }));
vi.mock('./multipart', () => ({ runUpload: vi.fn() }));
vi.mock('./outbox', async (actual) => ({
	...(await actual<typeof import('./outbox')>()),
	configureOutbox: (o: { handler: typeof handler }) => void (handler = o.handler),
	startOutbox: async () => {},
	enqueue: async (job: string, payload: { uuid?: string }) =>
		void enqueued.push(`${job}:${payload.uuid}`)
}));

const { initSync } = await import('./engine');
initSync();

const task = (jobType: string, payload: Record<string, unknown> = {}) =>
	({ id: 't', jobType, payload }) as unknown as SyncTask;

const book = (uuid: string, hasLocalFile = false) =>
	({ uuid, relativePath: `${uuid}.m4b`, type: ItemType.BOOK, hasLocalFile }) as LibraryItem;
const streamedLink = (uuid: string) => ({
	libraryItemUuid: uuid,
	providerName: 'jellyfin',
	syncStatus: 'stream'
});

beforeEach(() => {
	enqueued.length = 0;
	statusCalls.length = 0;
	unknownToServer = [];
	serverKeys = [];
	locals = [];
	resources = [];
	putExternal = async () => ({});
});

describe('first sync of streamed books', () => {
	it('registers a streamed book the server has never seen', async () => {
		locals = [book('s1')];
		resources = [streamedLink('s1')];
		unknownToServer = ['s1'];
		await handler(task('sync_identifiers'));
		expect(enqueued).toContain('upload_metadata:s1');
	});

	it('leaves alone a streamed book the server knows, deleted elsewhere included', async () => {
		locals = [book('s1')];
		resources = [streamedLink('s1')];
		await handler(task('sync_identifiers'));
		expect(statusCalls).toEqual([['s1']]);
		expect(enqueued).not.toContain('upload_metadata:s1');
	});

	it('asks only about streamed books, and not at all without any', async () => {
		locals = [book('local', true), book('cloud-copy')];
		await handler(task('sync_identifiers'));
		expect(statusCalls).toEqual([]);
		expect(enqueued).toEqual(['upload_metadata:local']);
	});

	it('still registers books with a file that /keys lacks', async () => {
		locals = [book('local', true), book('there', true), book('s1')];
		resources = [streamedLink('s1')];
		serverKeys = ['there.m4b'];
		await handler(task('sync_identifiers'));
		expect(statusCalls).toEqual([['s1']]);
		expect(enqueued.filter((e) => e.startsWith('upload_metadata'))).toEqual([
			'upload_metadata:local'
		]);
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
