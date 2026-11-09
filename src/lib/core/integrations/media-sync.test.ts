import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Tier } from '../types';

// What streaming a server book queues, in order.
const calls: string[] = [];

vi.mock('$env/static/public', () => ({
	PUBLIC_API_BASE_URL: '',
	PUBLIC_WEB_APP_URL: '',
	PUBLIC_REVENUECAT_API_KEY: ''
}));
vi.mock('../db', () => ({ getStore: async () => ({ getAll: async () => [] }) }));
vi.mock('../auth/session', () => ({
	loadAccount: async () => ({ id: 'a1', email: 'a@b.c', tier: Tier.LITE, revenuecatId: null })
}));
vi.mock('../sync/outbox', () => ({ enqueue: vi.fn() }));
vi.mock('../sync/engine', () => ({
	queueUploadMetadata: async (i: { uuid: string }) => void calls.push(`register:${i.uuid}`)
}));
vi.mock('../library/repository', () => ({
	getItemByPath: async () => undefined,
	nextOrderRank: async () => 0,
	putItem: async () => {},
	putChapters: async () => {},
	putArtwork: async () => {}
}));
vi.mock('../library/import', () => ({ importFiles: vi.fn() }));
vi.mock('../net', () => ({ appFetch: vi.fn() }));
vi.mock('./external', () => ({
	saveResource: async (r: { libraryItemUuid: string }) =>
		void calls.push(`link:${r.libraryItemUuid}`),
	resourcesOf: vi.fn()
}));
vi.mock('./hardcover-sync', () => ({ queueAutoMatch: async () => {} }));
vi.mock('./media-servers', () => ({
	SessionExpiredError: class {},
	ServerHttpError: class {},
	UnreachableError: class {},
	clientFor: () => ({ extensions: async (_: unknown, ids: string[]) => ({ [ids[0]]: 'm4b' }) })
}));
vi.mock('./servers', () => ({
	hostIdFor: () => 'host',
	isServerKind: () => true,
	markExpired: vi.fn(),
	serverAuth: async () => ({ headers: {} })
}));

const { streamBooks } = await import('./media-sync');

beforeEach(() => void (calls.length = 0));

describe('streaming a server book', () => {
	it('registers the book before queueing its link', async () => {
		const r = await streamBooks({ kind: 'jellyfin' } as never, [
			{ id: 'j1', title: 'Dune', author: 'Herbert', duration: 60 } as never
		]);
		const id = r.added[0].uuid;
		expect(calls).toEqual([`register:${id}`, `link:${id}`]);
	});
});
