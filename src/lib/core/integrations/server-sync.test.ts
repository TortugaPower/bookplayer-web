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
		kind: 'audiobookshelf',
		name: 'Home',
		accountId: 'u1',
		token: 'secret-token',
		createdAt: 1,
		...over,
		server: {
			url: 'https://abs.example.com/',
			username: 'reader',
			stableId: 'abs-123',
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

beforeEach(() => {
	rows.clear();
	queued.length = 0;
	requests.length = 0;
	tier = Tier.LITE;
	answer = () => ({ status: 200, body: {} });
	sync.resetSavedServersCache();
});

describe('saving a server to the account', () => {
	it('sends every field, never the password or token', async () => {
		server();
		await sync.runIntegrationTask(task('abs-123'));
		expect(requests).toEqual([
			{
				method: 'PUT',
				url: 'https://api.test/v1/user/integrations',
				body: {
					hostId: 'abs-123',
					providerName: 'audiobookshelf',
					url: 'https://abs.example.com/',
					port: null,
					username: 'reader',
					headers: { 'CF-Access-Client-Id': 'cf-id' }
				}
			}
		]);
		expect(JSON.stringify(requests)).not.toContain('secret-token');
	});

	it('sends a null username and empty headers when there are none', async () => {
		server({ kind: 'jellyfin' }, { username: null, headers: null, stableId: 'jf-1' });
		await sync.runIntegrationTask(task('jf-1'));
		expect(requests[0].body).toEqual({
			hostId: 'jf-1',
			providerName: 'jellyfin',
			url: 'https://abs.example.com/',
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
			url: 'https://jf.example.com',
			port: 8096,
			username: 'reader',
			headers: { 'X-Api-Key': 'k' }
		});
		expect(requests[0].body).toMatchObject({ port: 8096, headers: { 'X-Api-Key': 'k' } });
	});

	it('deletes the saved server when none is left here', async () => {
		await sync.runIntegrationTask(task('abs-123'));
		expect(requests).toEqual([
			{
				method: 'DELETE',
				url: 'https://api.test/v1/user/integrations',
				body: { hostId: 'abs-123' }
			}
		]);
	});

	it('keeps it saved while another account on the same server is still here', async () => {
		server({ id: 'c1' });
		server({ id: 'c2', accountId: 'u2', createdAt: 2 }, { username: 'other' });
		await servers.removeServer('c1');
		await vi.waitFor(() => expect(queued).toHaveLength(1));
		await sync.runIntegrationTask(task('abs-123'));
		expect(requests.filter((r) => !r.url.includes('abs.example.com'))).toEqual([
			expect.objectContaining({
				method: 'PUT',
				body: expect.objectContaining({ username: 'other' })
			})
		]);
	});

	it('queues only the hostId, so headers never sit in the queue', async () => {
		await servers.saveServer({
			kind: 'audiobookshelf',
			url: 'https://abs.example.com/',
			name: 'Home',
			login: { token: 't', userId: 'u1', username: 'reader', name: 'reader', stableId: 'abs-123' },
			probeStableId: null,
			headers: { 'CF-Access-Client-Secret': 'shh' }
		});
		await vi.waitFor(() => expect(queued).toHaveLength(1));
		expect(queued[0]).toEqual({
			jobType: 'sync_integration',
			payload: { hostId: 'abs-123' },
			taskID: 'integration:abs-123'
		});
	});

	it('queues nothing without Lite or Pro', async () => {
		tier = Tier.FREE;
		await sync.queueServerSync('abs-123');
		expect(queued).toEqual([]);
	});
});

describe('failures', () => {
	it('drops a body the API refuses (422) instead of retrying', async () => {
		server();
		answer = () => ({ status: 422, body: { message: 'bad url', error: 'invalid_request' } });
		await expect(sync.runIntegrationTask(task('abs-123'))).resolves.toBeUndefined();
	});

	it('ignores an API without the route (404)', async () => {
		server();
		answer = () => ({ status: 404, body: { message: 'Not Found' } });
		await expect(sync.runIntegrationTask(task('abs-123'))).resolves.toBeUndefined();
	});

	it('retries a 500 and leaves the servers here alone', async () => {
		server();
		answer = () => ({ status: 500, body: { message: 'db down', error: 'internal' } });
		const err = await sync.runIntegrationTask(task('abs-123')).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(classifyFailure(err, task('abs-123'))).toBe('retry');
		expect(rows.has('c1')).toBe(true);
	});

	it('parks the queue for the account on not_subscribed and tier_required, as library sync does', () => {
		const t = task('abs-123');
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
						hostId: 'jf-1',
						providerName: 'jellyfin',
						url: 'https://jf.example.com',
						port: null,
						username: null,
						headers: {},
						updatedAt: '2026-12-11T00:00:00Z'
					},
					{
						hostId: 'abs-123',
						providerName: 'audiobookshelf',
						url: 'https://abs.example.com',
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
				hostId: 'jf-1',
				providerName: 'jellyfin',
				url: 'https://jf.example.com',
				port: null,
				username: null,
				headers: {},
				updatedAt: '2026-12-11T00:00:00Z'
			},
			{
				hostId: 'abs-123',
				providerName: 'audiobookshelf',
				url: 'https://abs.example.com',
				port: 13378,
				username: 'reader',
				headers: { 'CF-Access-Client-Id': 'cf-id' },
				updatedAt: '2026-12-11T00:00:00Z'
			}
		]);
	});

	it('never takes a failed fetch for "none saved"', async () => {
		answer = () => ({ status: 500, body: { message: 'db down' } });
		expect(await sync.savedServerFor('abs-123', 'audiobookshelf')).toBeNull();
		// Asked again next time, not answered from an empty cache.
		answer = () => ({
			status: 200,
			body: {
				integrations: [
					{ hostId: 'abs-123', providerName: 'audiobookshelf', url: 'https://abs.example.com' }
				]
			}
		});
		expect(await sync.savedServerFor('abs-123', 'audiobookshelf')).toMatchObject({
			hostId: 'abs-123'
		});
	});

	it('takes a 404 (no such route yet) as none saved', async () => {
		answer = () => ({ status: 404, body: { message: 'Not Found' } });
		expect(await sync.savedServerFor('abs-123', 'audiobookshelf')).toBeNull();
	});

	it('uses what was fetched at sign-in, and fetches again for a server not in it', async () => {
		answer = () => ({
			status: 200,
			body: {
				integrations: [{ hostId: 'jf-1', providerName: 'jellyfin', url: 'https://jf.example.com' }]
			}
		});
		await sync.prefetchSavedServers();
		expect(await sync.savedServerFor('JF-1', 'jellyfin')).toMatchObject({ hostId: 'jf-1' });
		expect(requests).toHaveLength(1);
		await sync.savedServerFor('abs-123', 'audiobookshelf');
		expect(requests).toHaveLength(2);
	});
});

describe('saved servers to sign in to on this device', () => {
	const saved = [
		{ hostId: 'ABS-123', providerName: 'audiobookshelf', url: 'https://abs.example.com' },
		{ hostId: 'jf-1', providerName: 'jellyfin', url: 'https://jf.example.com' },
		{ hostId: 'hc', providerName: 'hardcover', url: 'https://hardcover.app' }
	];

	it('lists the ones with no server here', async () => {
		server();
		answer = () => ({ status: 200, body: { integrations: saved } });
		expect((await sync.savedServersNotHere(true)).map((s) => s.hostId)).toEqual(['jf-1']);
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
		server({}, { url: 'https://JF.example.com/', stableId: 'own-id' });
		rows.get('c1')!.kind = 'jellyfin';
		answer = () => ({ status: 200, body: { integrations: saved } });
		expect((await sync.savedServersNotHere(true)).map((s) => s.hostId)).toEqual(['ABS-123']);
	});

	it('stops listing a server removed here before its DELETE runs', async () => {
		server();
		answer = () => ({ status: 200, body: { integrations: saved } });
		await sync.prefetchSavedServers();
		await servers.removeServer('c1');
		await vi.waitFor(() => expect(queued).toHaveLength(1));
		expect((await sync.savedServersNotHere()).map((s) => s.hostId)).toEqual(['jf-1']);
	});
});

describe('restoring a streamed book’s server on a new device', () => {
	it('connects with the saved details and keeps the book’s hostId', async () => {
		answer = () => ({
			status: 200,
			body: {
				integrations: [
					{
						hostId: 'abs-123',
						providerName: 'audiobookshelf',
						url: 'https://abs.example.com',
						port: null,
						username: 'reader',
						headers: {}
					}
				]
			}
		});
		const book = { providerName: 'audiobookshelf', hostId: 'abs-123' };
		// Nothing here plays it yet.
		expect(await servers.serverForResource(book as never)).toBeNull();

		const saved = await sync.savedServerFor(book.hostId, book.providerName);
		expect(saved).toMatchObject({ url: 'https://abs.example.com', username: 'reader' });

		// The form signs in with only the password; this server reports no id of its own.
		await servers.saveServer({
			kind: 'audiobookshelf',
			url: saved!.url + '/',
			name: 'Home',
			login: { token: 't', userId: 'u1', username: 'reader', name: 'reader', stableId: null },
			probeStableId: null,
			headers: saved!.headers,
			hostId: saved!.hostId
		});
		const found = await servers.serverForResource(book as never);
		expect(found?.server?.stableId).toBe('abs-123');
		expect(servers.hostIdFor(found!)).toBe('abs-123');
	});

	it('keeps the book’s hostId over the id the server reports', async () => {
		const c = await servers.saveServer({
			kind: 'audiobookshelf',
			url: 'https://abs.example.com/',
			name: 'Home',
			login: { token: 't', userId: 'u1', username: 'reader', name: 'reader', stableId: 'own-id' },
			probeStableId: 'own-id',
			headers: {},
			hostId: 'abs-123'
		});
		expect(servers.hostIdFor(c)).toBe('abs-123');
	});

	it('keeps an address hostId as the address', async () => {
		const c = await servers.saveServer({
			kind: 'audiobookshelf',
			url: 'https://abs.example.com:8443/',
			name: 'Home',
			login: { token: 't', userId: 'u1', username: 'reader', name: 'reader', stableId: 'own-id' },
			probeStableId: null,
			headers: {},
			hostId: 'https://abs.example.com:8443'
		});
		expect(c.server?.stableId).toBeNull();
		expect(servers.hostIdFor(c)).toBe('https://abs.example.com:8443');
	});
});
