import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Tier, type SyncTask } from '../types';
import type { Connection } from './connections';

vi.mock('$env/static/public', () => ({
	PUBLIC_API_BASE_URL: 'https://api.test/v1',
	PUBLIC_WEB_APP_URL: '',
	PUBLIC_REVENUECAT_API_KEY: ''
}));

// The connections table, in memory.
const rows = new Map<string, Connection>();
const store = {
	get: async (_t: string, id: string) => rows.get(id),
	getAll: async () => [...rows.values()],
	getByIndex: async (_t: string, _ix: string, kind: string) =>
		[...rows.values()].filter((r) => r.kind === kind),
	put: async (_t: string, row: Connection) => void rows.set(row.id, row),
	delete: async (_t: string, id: string) => void rows.delete(id)
};
vi.mock('../db', () => ({ getStore: async () => store }));

let tier = Tier.LITE;
vi.mock('../auth/session', () => ({
	loadAccount: async () => ({ id: 'acct', email: 'a@b.c', tier, revenuecatId: null }),
	loadToken: async () => 'token',
	// Sealing is beside the point here.
	sealSecret: async (s: string) => s,
	openSecret: async (s: string) => s
}));

const queued: { jobType: string; payload: Record<string, unknown>; taskID?: string }[] = [];
vi.mock('../sync/outbox', () => ({
	enqueue: async (jobType: string, payload: Record<string, unknown>, taskID?: string) =>
		void queued.push({ jobType, payload, taskID }),
	listTasks: async () => queued,
	ACCOUNTLESS_QUEUES: ['hardcover', 'servers']
}));

// Every request to the API, and the answer each route gives.
const requests: { method: string; url: string; body: unknown }[] = [];
let answer: (method: string) => { status: number; body?: unknown } = () => ({
	status: 200,
	body: {}
});
vi.mock('../net', () => ({
	resolveApiBase: (u: string) => u,
	appFetch: async (url: string, init: RequestInit) => {
		const method = init.method ?? 'GET';
		requests.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
		const a = answer(method);
		return new Response(a.body === undefined ? '' : JSON.stringify(a.body), { status: a.status });
	}
}));

const { integrationsApi } = await import('../api/integrations');
const sync = await import('./server-sync');
const servers = await import('./servers');
const { classifyFailure } = await import('../sync/failure');
const { ApiError } = await import('../api/client');

function server(over: Partial<Connection> = {}, info: Partial<Connection['server']> = {}) {
	const c: Connection = {
		id: 'c1',
		kind: 'jellyfin',
		name: 'Home',
		accountId: 'u1',
		token: 'secret-token',
		createdAt: 1,
		...over,
		server: {
			url: 'https://jf.example.com/',
			username: 'reader',
			stableId: 'jf-123',
			selectedLibraryId: null,
			headers: JSON.stringify({ 'CF-Access-Client-Id': 'cf-id' }),
			...info
		}
	};
	rows.set(c.id, c);
	return c;
}

const task = (hostId: string) =>
	({
		id: 't1',
		taskID: `integration:${hostId}`,
		queueKey: 'preferences',
		jobType: 'sync_integration',
		payload: { hostId }
	}) as unknown as SyncTask;

const storage = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: (k: string) => storage.get(k) ?? null,
	setItem: (k: string, v: string) => void storage.set(k, v),
	removeItem: (k: string) => void storage.delete(k)
});

beforeEach(() => {
	storage.clear();
	rows.clear();
	queued.length = 0;
	requests.length = 0;
	tier = Tier.LITE;
	answer = () => ({ status: 200, body: {} });
	sync.resetSavedServersCache();
});

describe('saving a server to the account', () => {
	it('sends every field, never the password, token or header values', async () => {
		server();
		await sync.runIntegrationTask(task('jf-123'));
		expect(requests).toEqual([
			{
				method: 'PUT',
				url: 'https://api.test/v1/user/integrations',
				body: {
					hostId: 'jf-123',
					providerName: 'jellyfin',
					url: 'https://jf.example.com',
					port: null,
					username: 'reader',
					headers: { 'CF-Access-Client-Id': '' }
				}
			}
		]);
		expect(JSON.stringify(requests)).not.toContain('secret-token');
		expect(JSON.stringify(requests)).not.toContain('cf-id');
	});

	it('sends a null username and empty headers when there are none', async () => {
		server({}, { username: null, headers: null, stableId: 'jf-9' });
		await sync.runIntegrationTask(task('jf-9'));
		expect(requests[0].body).toEqual({
			hostId: 'jf-9',
			providerName: 'jellyfin',
			url: 'https://jf.example.com',
			port: null,
			username: null,
			headers: {}
		});
	});

	it('sends the port when given separately', async () => {
		answer = () => ({ status: 200, body: { integration: { hostId: 'h' } } });
		await integrationsApi.put({
			hostId: 'h',
			providerName: 'jellyfin',
			url: 'https://jf-other.example.com',
			port: 8096,
			username: 'reader',
			headers: { 'X-Api-Key': 'k' }
		});
		expect(requests[0].body).toMatchObject({ port: 8096, headers: { 'X-Api-Key': 'k' } });
	});

	it('deletes the saved server when none is left here', async () => {
		await sync.runIntegrationTask(task('jf-123'));
		expect(requests).toEqual([
			{
				method: 'DELETE',
				url: 'https://api.test/v1/user/integrations',
				body: { hostId: 'jf-123' }
			}
		]);
	});

	it('keeps it saved while another account on the same server is still here', async () => {
		server({ id: 'c1' });
		server({ id: 'c2', accountId: 'u2', createdAt: 2 }, { username: 'other' });
		await servers.removeServer('c1');
		await vi.waitFor(() => expect(queued).toHaveLength(1));
		await sync.runIntegrationTask(task('jf-123'));
		expect(requests.filter((r) => !r.url.includes('jf.example.com'))).toEqual([
			expect.objectContaining({
				method: 'PUT',
				body: expect.objectContaining({ username: 'other' })
			})
		]);
	});

	it('queues only the hostId, so headers never sit in the queue', async () => {
		await servers.saveServer({
			kind: 'jellyfin',
			url: 'https://jf.example.com/',
			name: 'Home',
			login: { token: 't', userId: 'u1', username: 'reader', name: 'reader', stableId: 'jf-123' },
			probeStableId: null,
			headers: { 'CF-Access-Client-Secret': 'shh' }
		});
		await vi.waitFor(() => expect(queued).toHaveLength(1));
		expect(queued[0]).toEqual({
			jobType: 'sync_integration',
			payload: { hostId: 'jf-123' },
			taskID: 'integration:jf-123'
		});
	});

	it('queues nothing without Lite or Pro', async () => {
		tier = Tier.FREE;
		await sync.queueServerSync('jf-123');
		expect(queued).toEqual([]);
	});
	it('signed in again at a new address, sends that one and deletes nothing', async () => {
		server({ kind: 'audiobookshelf' }, { url: 'https://abs.example.com/', stableId: null });
		await servers.saveServer({
			kind: 'audiobookshelf',
			url: 'https://abs.tailnet.example.com/',
			name: 'Home',
			login: { token: 't', userId: 'u1', username: 'reader', name: 'reader', stableId: null },
			probeStableId: null,
			headers: {},
			replacingId: 'c1'
		});
		await vi.waitFor(() => expect(queued).toHaveLength(1));
		expect(queued[0].taskID).toBe('integration:https://abs.tailnet.example.com');
	});
});

describe('failures', () => {
	it('drops a body the API refuses (422) instead of retrying', async () => {
		server();
		answer = () => ({ status: 422, body: { message: 'bad url', error: 'invalid_request' } });
		await expect(sync.runIntegrationTask(task('jf-123'))).resolves.toBeUndefined();
	});

	it('ignores an API without the route (404)', async () => {
		server();
		answer = () => ({ status: 404, body: { message: 'Not Found' } });
		await expect(sync.runIntegrationTask(task('jf-123'))).resolves.toBeUndefined();
	});

	it('retries a 500 and leaves the servers here alone', async () => {
		server();
		answer = () => ({ status: 500, body: { message: 'db down', error: 'internal' } });
		const err = await sync.runIntegrationTask(task('jf-123')).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(classifyFailure(err, task('jf-123'))).toBe('retry');
		expect(rows.has('c1')).toBe(true);
	});

	it('parks the queue for the account on not_subscribed and tier_required, as library sync does', () => {
		const t = task('jf-123');
		expect(classifyFailure(new ApiError(400, 'not_subscribed', 'x', null), t)).toBe('account');
		expect(classifyFailure(new ApiError(403, 'tier_required', 'x', null), t)).toBe('account');
	});
});

describe('fetching saved servers', () => {
	it('decodes nulls and empty headers', async () => {
		answer = () => ({
			status: 200,
			body: {
				integrations: [
					{
						hostId: 'jf-9',
						providerName: 'jellyfin',
						url: 'https://jf-other.example.com',
						port: null,
						username: null,
						headers: {},
						updatedAt: '2026-12-11T00:00:00Z'
					},
					{
						hostId: 'jf-123',
						providerName: 'jellyfin',
						url: 'https://jf.example.com',
						port: 13378,
						username: 'reader',
						headers: { 'CF-Access-Client-Id': 'cf-id' },
						updatedAt: '2026-12-11T00:00:00Z'
					}
				]
			}
		});
		expect(await integrationsApi.list()).toEqual([
			{
				hostId: 'jf-9',
				providerName: 'jellyfin',
				url: 'https://jf-other.example.com',
				port: null,
				username: null,
				headers: {},
				updatedAt: '2026-12-11T00:00:00Z'
			},
			{
				hostId: 'jf-123',
				providerName: 'jellyfin',
				url: 'https://jf.example.com',
				port: 13378,
				username: 'reader',
				headers: { 'CF-Access-Client-Id': 'cf-id' },
				updatedAt: '2026-12-11T00:00:00Z'
			}
		]);
	});

	it('never takes a failed fetch for "none saved"', async () => {
		answer = () => ({ status: 500, body: { message: 'db down' } });
		expect(await sync.savedServerFor('jf-123', 'jellyfin')).toBeNull();
		// Asked again next time, not answered from an empty cache.
		answer = () => ({
			status: 200,
			body: {
				integrations: [
					{ hostId: 'jf-123', providerName: 'jellyfin', url: 'https://jf.example.com' }
				]
			}
		});
		expect(await sync.savedServerFor('jf-123', 'jellyfin')).toMatchObject({
			hostId: 'jf-123'
		});
	});

	it('takes a 404 (no such route yet) as none saved', async () => {
		answer = () => ({ status: 404, body: { message: 'Not Found' } });
		expect(await sync.savedServerFor('jf-123', 'jellyfin')).toBeNull();
	});

	it('uses what was fetched at sign-in, and fetches again for a server not in it', async () => {
		answer = () => ({
			status: 200,
			body: {
				integrations: [
					{ hostId: 'jf-9', providerName: 'jellyfin', url: 'https://jf-other.example.com' }
				]
			}
		});
		await sync.prefetchSavedServers();
		expect(await sync.savedServerFor('JF-9', 'jellyfin')).toMatchObject({ hostId: 'jf-9' });
		expect(requests).toHaveLength(1);
		await sync.savedServerFor('jf-123', 'jellyfin');
		expect(requests).toHaveLength(2);
	});
});

describe('saved servers to sign in to on this device', () => {
	const saved = [
		{ hostId: 'JF-123', providerName: 'jellyfin', url: 'https://jf.example.com' },
		{ hostId: 'jf-9', providerName: 'jellyfin', url: 'https://jf-other.example.com' },
		{ hostId: 'hc', providerName: 'hardcover', url: 'https://hardcover.app' }
	];

	it('lists the ones with no server here', async () => {
		server();
		answer = () => ({ status: 200, body: { integrations: saved } });
		expect((await sync.savedServersNotHere(true)).map((s) => s.hostId)).toEqual(['jf-9']);
	});

	it('keeps the last list when a fetch fails, and lists none without Lite or Pro', async () => {
		answer = () => ({ status: 200, body: { integrations: saved } });
		await sync.prefetchSavedServers();
		answer = () => ({ status: 500, body: { message: 'db down' } });
		expect(await sync.savedServersNotHere(true)).toHaveLength(2);
		tier = Tier.FREE;
		expect(await sync.savedServersNotHere(true)).toEqual([]);
	});

	it('does not list a server here at the same address under another id', async () => {
		server({}, { url: 'https://JF-other.example.com/', stableId: 'own-id' });
		rows.get('c1')!.kind = 'jellyfin';
		answer = () => ({ status: 200, body: { integrations: saved } });
		expect((await sync.savedServersNotHere(true)).map((s) => s.hostId)).toEqual(['JF-123']);
	});

	it('stops listing a server removed here before its DELETE runs', async () => {
		server();
		answer = () => ({ status: 200, body: { integrations: saved } });
		await sync.prefetchSavedServers();
		await servers.removeServer('c1');
		await vi.waitFor(() => expect(queued).toHaveLength(1));
		expect((await sync.savedServersNotHere()).map((s) => s.hostId)).toEqual(['jf-9']);
	});
});

describe('restoring a streamed book’s server on a new device', () => {
	it('connects with the saved details under the book’s hostId', async () => {
		answer = () => ({
			status: 200,
			body: {
				integrations: [
					{
						hostId: 'jf-123',
						providerName: 'jellyfin',
						url: 'https://jf.example.com',
						port: null,
						username: 'reader',
						headers: {}
					}
				]
			}
		});
		const book = { providerName: 'jellyfin', hostId: 'jf-123' };
		// Nothing here plays it yet.
		expect(await servers.serverForResource(book as never)).toBeNull();

		const saved = await sync.savedServerFor(book.hostId, book.providerName);
		expect(saved).toMatchObject({ url: 'https://jf.example.com', username: 'reader' });

		// The form signs in with only the password; the server reports its own id.
		await servers.saveServer({
			kind: 'jellyfin',
			url: saved!.url + '/',
			name: 'Home',
			login: { token: 't', userId: 'u1', username: 'reader', name: 'reader', stableId: null },
			probeStableId: 'jf-123',
			headers: saved!.headers
		});
		const found = await servers.serverForResource(book as never);
		expect(servers.hostIdFor(found!)).toBe('jf-123');
	});
});

describe('an Audiobookshelf server’s hostId', () => {
	it('is its cleaned-up address, never the "server-settings" it reports', async () => {
		const c = await servers.saveServer({
			kind: 'audiobookshelf',
			url: 'https://ABS.example.com:8443/',
			name: 'Home',
			login: {
				token: 't',
				userId: 'u1',
				username: 'reader',
				name: 'reader',
				stableId: 'server-settings'
			},
			probeStableId: null,
			headers: {}
		});
		expect(c.server?.stableId).toBeNull();
		expect(servers.hostIdFor(c)).toBe('https://abs.example.com:8443');
		await sync.runIntegrationTask(task('https://abs.example.com:8443'));
		expect(requests.at(-1)?.body).toMatchObject({
			hostId: 'https://abs.example.com:8443',
			url: 'https://abs.example.com:8443'
		});
	});

	it('plays a book streamed before, whose hostId is "server-settings"', async () => {
		server({ kind: 'audiobookshelf' }, { url: 'https://abs.example.com/', stableId: null });
		const book = { providerName: 'audiobookshelf', hostId: 'server-settings' };
		expect((await servers.serverForResource(book as never))?.id).toBe('c1');
	});

	it('is the address on a row saved before, and plays the book that has it', async () => {
		server(
			{ kind: 'audiobookshelf' },
			{ url: 'https://abs.example.com/', stableId: 'server-settings' }
		);
		expect(servers.hostIdFor(rows.get('c1')!)).toBe('https://abs.example.com');
		const book = { providerName: 'audiobookshelf', hostId: 'https://abs.example.com' };
		expect((await servers.serverForResource(book as never))?.id).toBe('c1');
	});
});

describe('servers another device removed from the account', () => {
	const onAccount = (...hostIds: string[]) =>
		(answer = (method) =>
			method === 'GET'
				? {
						status: 200,
						body: {
							integrations: hostIds.map((hostId) => ({
								hostId,
								providerName: 'jellyfin',
								url: 'https://jf.example.com',
								username: 'reader',
								headers: {}
							}))
						}
					}
				: { status: 200, body: {} });

	/** Signed in, this device's servers sent, and these seen on the account since. */
	async function sent(...hostIds: string[]) {
		await sync.removeServersGoneFromAccount();
		queued.length = 0;
		onAccount(...hostIds);
		await sync.removeServersGoneFromAccount();
		requests.length = 0;
	}

	it('first sends this device’s servers, and removes nothing', async () => {
		server();
		onAccount();
		await sync.removeServersGoneFromAccount();
		expect(queued.map((q) => q.taskID)).toEqual(['integration:jf-123']);
		expect(requests).toEqual([]);
		expect(rows.size).toBe(1);
	});

	it('removes one no longer on the account, without sending anything', async () => {
		server();
		server({ id: 'c2' }, { stableId: 'abs-456', url: 'https://other.example.com/' });
		await sent('jf-123', 'abs-456');
		onAccount('JF-123');
		await sync.removeServersGoneFromAccount();
		expect([...rows.keys()]).toEqual(['c1']);
		expect(queued).toEqual([]);
		expect(
			requests.filter((r) => r.url.includes('/user/integrations')).map((r) => r.method)
		).toEqual(['GET']);
	});

	it('never removes a server the account never got (refused, or its task dismissed)', async () => {
		server();
		await sent('jf-123');
		server({ id: 'c2' }, { stableId: 'jf-456', url: 'https://other.example.com/' });
		answer = () => ({ status: 422, body: { message: 'bad url', error: 'invalid_request' } });
		await sync.runIntegrationTask(task('jf-456'));
		onAccount('jf-123');
		await sync.removeServersGoneFromAccount();
		expect([...rows.keys()].sort()).toEqual(['c1', 'c2']);
	});

	it('removes nothing when a server changes while the list is read', async () => {
		server();
		await sent('jf-123');
		onAccount();
		const read = answer;
		answer = (method) => {
			void sync.queueServerSync('jf-999');
			return read(method);
		};
		await sync.removeServersGoneFromAccount();
		expect(rows.size).toBe(1);
	});

	it('removes nothing while a server change waits to be sent', async () => {
		server();
		await sent('jf-123');
		await sync.queueServerSync('jf-123');
		onAccount();
		await sync.removeServersGoneFromAccount();
		expect(rows.size).toBe(1);
		expect(requests).toEqual([]);
	});

	it('removes nothing when the list can’t be read, or the API lacks the route', async () => {
		server();
		await sent('jf-123');
		for (const status of [500, 404]) {
			answer = () => ({ status });
			await sync.removeServersGoneFromAccount();
		}
		expect(rows.size).toBe(1);
	});

	it('sends the servers again once the API has the route, before comparing', async () => {
		server();
		await sent('jf-123');
		answer = () => ({ status: 404 });
		await sync.runIntegrationTask(task('jf-123'));
		// The route ships: its first list is empty.
		onAccount();
		await sync.removeServersGoneFromAccount();
		expect(rows.size).toBe(1);
		expect(queued.map((q) => q.taskID)).toEqual(['integration:jf-123']);
	});

	it('sends nothing more while the API still lacks the route', async () => {
		server();
		await sent('jf-123');
		answer = () => ({ status: 404 });
		await sync.runIntegrationTask(task('jf-123'));
		queued.length = 0;
		await sync.removeServersGoneFromAccount();
		expect(queued).toEqual([]);
	});

	it('sends the servers again after signing out, before comparing', async () => {
		server();
		await sent('jf-123');
		sync.forgetServersSent();
		onAccount();
		await sync.removeServersGoneFromAccount();
		expect(rows.size).toBe(1);
		expect(queued.map((q) => q.taskID)).toEqual(['integration:jf-123']);
	});
});
