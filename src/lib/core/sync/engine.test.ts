import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { ItemType, Tier, type LibraryItem, type SyncTask } from '../types';

// The server, the local library and the outbox, faked.
let putExternal: () => Promise<unknown>;
const items = new Map<string, LibraryItem>();
const links = new Set<string>();
let account = { id: 'a1', email: 'a@b.c', tier: Tier.PRO, revenuecatId: null };
const enqueued: string[] = [];
const resourceUploads: string[] = [];
let handler: (task: SyncTask) => Promise<void>;

vi.mock('$env/static/public', () => ({
	PUBLIC_API_BASE_URL: '',
	PUBLIC_WEB_APP_URL: '',
	PUBLIC_REVENUECAT_API_KEY: ''
}));
vi.mock('../api/library', () => ({
	libraryApi: { putExternal: () => putExternal() },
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
	allResources: async () => [],
	getResource: async (uuid: string, provider: string) =>
		links.has(`${uuid}:${provider}`) ? { libraryItemUuid: uuid, providerName: provider } : null,
	mergeResourcesFromWire: vi.fn(),
	queueResourceUpload: async (r: { libraryItemUuid: string }) =>
		void resourceUploads.push(r.libraryItemUuid)
}));
vi.mock('../library/repository', () => ({ getItem: async (uuid: string) => items.get(uuid) }));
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
const { ParkedError } = await import('./outbox');
initSync();

const linkTask = (uuid: string) =>
	({
		id: 't',
		jobType: 'upload_external_resource',
		payload: { uuid, providerName: 'jellyfin', providerId: 'j1' }
	}) as unknown as SyncTask;
const missing = () => Promise.reject(new ApiError(404, 'item_not_found', 'no item', null));

let n = 0;
/** A fresh book with a Jellyfin link, so tests don't share the once-per-session memory. */
function book(): string {
	const uuid = `book-${++n}`;
	items.set(uuid, { uuid, type: ItemType.BOOK, hasLocalFile: false } as LibraryItem);
	links.add(`${uuid}:jellyfin`);
	return uuid;
}

beforeEach(() => {
	enqueued.length = 0;
	resourceUploads.length = 0;
	account = { ...account, id: 'a1' };
	putExternal = async () => ({});
});

describe('link upload when the server lacks the book', () => {
	it('re-registers the book, then queues the link again behind it', async () => {
		const uuid = book();
		putExternal = missing;
		await handler(linkTask(uuid));
		expect(enqueued).toEqual([`upload_metadata:${uuid}`]);
		expect(resourceUploads).toEqual([uuid]);
	});

	it('parks the link on a second miss', async () => {
		const uuid = book();
		putExternal = missing;
		await handler(linkTask(uuid));
		await expect(handler(linkTask(uuid))).rejects.toBeInstanceOf(ParkedError);
		expect(enqueued).toHaveLength(1);
	});

	it('tries again for another account', async () => {
		const uuid = book();
		putExternal = missing;
		await handler(linkTask(uuid));
		account = { ...account, id: 'a2' };
		await handler(linkTask(uuid));
		expect(enqueued).toEqual([`upload_metadata:${uuid}`, `upload_metadata:${uuid}`]);
	});

	it('drops the link when the book or the link is gone', async () => {
		putExternal = missing;
		await handler(linkTask('not-here'));
		const uuid = book();
		links.delete(`${uuid}:jellyfin`);
		await handler(linkTask(uuid));
		expect(enqueued).toEqual([]);
		expect(resourceUploads).toEqual([]);
	});

	it('rethrows any other error', async () => {
		const uuid = book();
		putExternal = () => Promise.reject(new ApiError(500, null, 'boom', null));
		await expect(handler(linkTask(uuid))).rejects.toThrow('boom');
		expect(enqueued).toEqual([]);
	});
});
