import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory stand-in for the Store interface, one map per table.
type Row = Record<string, unknown>;
const tables = new Map<string, Map<unknown, Row>>();
const table = (t: string) => tables.get(t) ?? tables.set(t, new Map()).get(t)!;
const store = {
	secureKv: true,
	get: async (t: string, key: string) => table(t).get(key),
	getAll: async (t: string) => [...table(t).values()],
	getByIndex: async (t: string, ix: string, v: unknown) =>
		[...table(t).values()].filter((r) => r[ix] === v),
	countByIndex: async (t: string, ix: string, v: unknown) =>
		[...table(t).values()].filter((r) => r[ix] === v).length,
	put: async (t: string, row: Row) => void table(t).set(row.uuid ?? row.id ?? row.key, row),
	putMany: async (t: string, rows: Row[]) => {
		for (const row of rows) await store.put(t, row);
	},
	delete: async (t: string, key: string) => void table(t).delete(key),
	deleteByIndex: async (t: string, ix: string, v: unknown) => {
		for (const [k, r] of table(t)) if (r[ix] === v) table(t).delete(k);
	},
	clear: async (t: string) => table(t).clear()
};
vi.mock('../db', () => ({
	getStore: async () => store,
	kvGet: async (key: string) => table('kv').get(key)?.value,
	kvSet: async (key: string, value: unknown) => void table('kv').set(key, { key, value }),
	kvDelete: async (key: string) => void table('kv').delete(key)
}));

const api = vi.hoisted(() => ({ deleteAccount: vi.fn() }));
vi.mock('../api/auth', () => ({ authApi: api }));
vi.mock('../billing/revenuecat', () => ({ resetPurchases: async () => undefined }));
vi.mock('../sync/engine', () => ({ requestIdentifiersSync: vi.fn(), requestPreferences: vi.fn() }));
vi.mock('../sync/multipart', () => ({ cancelUploads: vi.fn() }));
vi.mock('./passkey', () => ({
	checkCode: vi.fn(),
	registerPasskey: vi.fn(),
	sendCode: vi.fn(),
	signInWithPasskey: vi.fn()
}));
vi.mock('./tier', () => ({ can: {}, resolveTier: vi.fn() }));

vi.stubGlobal('localStorage', {
	getItem: () => null,
	setItem: () => undefined,
	removeItem: () => undefined
});
const { auth } = await import('./service');
const { loadAccount, loadToken, saveAccount, storeToken } = await import('./session');
const { Tier } = await import('../types');

describe('deleting the account', () => {
	const mine: [string, Row][] = [
		['library_items', { uuid: 'imported', title: 'Walden', currentTime: 1200 }],
		['bookmarks', { id: 'bookmark', note: 'the pond' }],
		['connections', { id: 'my-server', kind: 'jellyfin' }]
	];
	const kept = () => Promise.all(mine.map(async ([t]) => [t, (await store.getAll(t))[0]]));

	beforeEach(async () => {
		tables.clear();
		api.deleteAccount.mockReset();
		await storeToken('token');
		await saveAccount({ id: '1', email: 'a@b.c', tier: Tier.PRO, revenuecatId: 'rc' });
		for (const [t, row] of mine) await store.put(t, row);
		await store.put('sync_tasks', { id: 'rename', queueKey: 'sync' });
	});

	it('signs out, and keeps the books, places and servers of this device', async () => {
		await auth.deleteAccount();

		expect(api.deleteAccount).toHaveBeenCalledOnce();
		expect([await loadToken(), await loadAccount()]).toEqual([null, null]);
		expect(await store.getAll('sync_tasks')).toEqual([]);
		expect(await kept()).toEqual(mine);
	});

	it('changes nothing when the server could not delete it', async () => {
		api.deleteAccount.mockRejectedValue(new Error('offline'));

		await expect(auth.deleteAccount()).rejects.toThrow('offline');

		expect(await loadToken()).toBe('token');
		expect((await loadAccount())?.id).toBe('1');
		expect(await store.getAll('sync_tasks')).toHaveLength(1);
		expect(await kept()).toEqual(mine);
	});
});
