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
const requests: { method: string; url: string; body: unknown; signal?: AbortSignal | null }[] = [];
let answer: (method: string) => { status: number; body?: unknown } = () => ({
	status: 200,
	body: {}
});
vi.mock('../net', () => ({
	resolveApiBase: (u: string) => u,
	appFetch: async (url: string, init: RequestInit) => {
		const method = init.method ?? 'GET';
		requests.push({
			method,
			url,
			body: init.body ? JSON.parse(String(init.body)) : undefined,
			signal: init.signal
		});
		const a = answer(method);
		// A string is sent as is: Express's HTML error pages.
		const body =
			a.body === undefined ? '' : typeof a.body === 'string' ? a.body : JSON.stringify(a.body);
		return new Response(body, { status: a.status });
	}
}));

const { integrationsApi } = await import('../api/integrations');
const sync = await import('./server-sync');
const servers = await import('./servers');
const { classifyFailure } = await import('../sync/failure');
const { ApiError } = await import('../api/client');

const UUID = 'a0000000-0000-4000-8000-000000000001';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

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
			uuid: UUID,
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

const task = (hostId: string, providerName = 'jellyfin') =>
	({
		id: 't1',
		taskID: `integration:${hostId}`,
		queueKey: 'preferences',
		jobType: 'sync_integration',
		payload: { hostId, providerName }
	}) as unknown as SyncTask;

/** Express's answer for a route it doesn't have. */
const NO_ROUTE = {
	status: 404,
	body: '<!DOCTYPE html><pre>Cannot PUT /v1/user/integrations</pre>'
};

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
					uuid: UUID,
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
			uuid: UUID,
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
			uuid: UUID,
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

	it('queues only the hostId and provider, so headers never sit in the queue', async () => {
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
			payload: { hostId: 'jf-123', providerName: 'jellyfin' },
			taskID: 'integration:jf-123'
		});
	});

	it('queues nothing without Lite or Pro', async () => {
		tier = Tier.FREE;
		await sync.queueServerSync('jf-123', 'jellyfin');
		expect(queued).toEqual([]);
	});

	it('sends the address without user, password, query, fragment or trailing slash', async () => {
		server({}, { url: 'https://me:pw@JF.example.com:8920/Jellyfin/?a=1#top' });
		await sync.runIntegrationTask(task('jf-123'));
		expect(requests[0].body).toMatchObject({
			url: 'https://jf.example.com:8920/Jellyfin',
			port: null
		});
	});

	it('reads what is saved under the host for that provider only', async () => {
		server({ kind: 'audiobookshelf' }, { url: 'https://jf.example.com/', stableId: null });
		await sync.runIntegrationTask(task('https://jf.example.com', 'jellyfin'));
		expect(requests.map((r) => r.method)).toEqual(['DELETE']);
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
	it('drops any coded 4xx the API answers instead of parking it', async () => {
		server();
		for (const [status, error] of [
			[422, 'invalid_request'],
			[400, 'bad_request'],
			[409, 'conflict'],
			[404, 'not_found']
		] as const) {
			answer = () => ({ status, body: { message: 'no', error } });
			await expect(sync.runIntegrationTask(task('jf-123'))).resolves.toBeUndefined();
		}
	});

	it('counts the task done on an API without the route (Express’s HTML 404)', async () => {
		server();
		answer = () => NO_ROUTE;
		await expect(sync.runIntegrationTask(task('jf-123'))).resolves.toBeUndefined();
	});

	it('retries an uncoded 4xx', async () => {
		server();
		answer = () => ({ status: 404, body: { message: 'Not Found' } });
		const err = await sync.runIntegrationTask(task('jf-123')).catch((e) => e);
		expect(classifyFailure(err, task('jf-123'))).toBe('retry');
	});

	it('hands the account codes to the account check', async () => {
		server();
		answer = () => ({ status: 403, body: { message: 'no', error: 'tier_required' } });
		const err = await sync.runIntegrationTask(task('jf-123')).catch((e) => e);
		expect(classifyFailure(err, task('jf-123'))).toBe('account');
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
						uuid: UUID.toUpperCase(),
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
				uuid: null,
				hostId: 'jf-9',
				providerName: 'jellyfin',
				url: 'https://jf-other.example.com',
				port: null,
				username: null,
				headers: {},
				updatedAt: '2026-12-11T00:00:00Z'
			},
			{
				uuid: UUID,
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

	it('reads the account every time, waiting at most 5 seconds', async () => {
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
		expect(await sync.savedServerFor('JF-9', 'jellyfin')).toMatchObject({ hostId: 'jf-9' });
		expect(requests).toHaveLength(3);
		expect(requests.at(-1)?.signal).toBeInstanceOf(AbortSignal);
	});

	it('finds a book imported before its server reported an id, by address', async () => {
		answer = () => ({
			status: 200,
			body: {
				integrations: [{ hostId: 'jf-9', providerName: 'jellyfin', url: 'https://JF.example.com/' }]
			}
		});
		expect(await sync.savedServerFor('https://jf.example.com', 'jellyfin')).toMatchObject({
			hostId: 'jf-9'
		});
	});

	it('never offers an entry saved as "server-settings"', async () => {
		answer = () => ({
			status: 200,
			body: {
				integrations: [
					{
						hostId: 'server-settings',
						providerName: 'audiobookshelf',
						url: 'https://abs.example.com'
					}
				]
			}
		});
		expect(await sync.savedServerFor('server-settings', 'audiobookshelf')).toBeNull();
		expect(await sync.savedServersNotHere(true)).toEqual([]);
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
		await sync.runIntegrationTask(task('https://abs.example.com:8443', 'audiobookshelf'));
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

describe('the account is the truth', () => {
	const SENT = 'bookplayer.serversSent';
	const CONFIRMED = 'bookplayer.serversConfirmed';
	let clock = 0;
	/** A root refresh, past the 5-minute wait since the last. */
	const refresh = () => sync.removeServersGoneFromAccount((clock += 6 * 60_000));
	const confirmed = () =>
		(JSON.parse(storage.get(CONFIRMED) ?? '{}') as { hosts?: string[] }).hosts ?? [];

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

	/** Signed in, this device's servers sent, and these seen on the account. */
	function sent(...confirmedHosts: string[]) {
		storage.set(SENT, 'acct');
		storage.set(CONFIRMED, JSON.stringify({ accountId: 'acct', hosts: confirmedHosts }));
	}

	it('ignores servers confirmed under another account: sends them, removes nothing', async () => {
		server();
		storage.set(CONFIRMED, JSON.stringify({ accountId: 'deleted', hosts: ['jf-123'] }));
		onAccount();
		await refresh();
		expect(queued.map((q) => q.taskID)).toEqual(['integration:jf-123']);
		queued.length = 0;
		await refresh();
		await refresh();
		expect(rows.size).toBe(1);
	});

	const apiCalls = () =>
		requests.filter((r) => r.url.includes('/user/integrations')).map((r) => r.method);

	it('first sends this device’s servers, and removes nothing', async () => {
		server();
		onAccount();
		await refresh();
		expect(queued.map((q) => q.taskID)).toEqual(['integration:jf-123']);
		expect(requests).toEqual([]);
		expect(rows.size).toBe(1);
	});

	it('sends again after a lapse, except the servers the account was seen to list', async () => {
		server();
		server({ id: 'c2' }, { stableId: 'jf-456', url: 'https://other.example.com/' });
		sent('jf-123');
		sync.forgetServersSent();
		await refresh();
		expect(queued.map((q) => q.taskID)).toEqual(['integration:jf-456']);
		expect(confirmed()).toEqual(['jf-123']);
	});

	it('forgets the confirmed servers on sign-out only', () => {
		sent('jf-123');
		sync.forgetServersSent();
		expect(confirmed()).toEqual(['jf-123']);
		sync.forgetConfirmedServers();
		expect(confirmed()).toEqual([]);
	});

	it('confirms the servers the account lists', async () => {
		server();
		sent();
		onAccount('JF-123');
		await refresh();
		expect(confirmed()).toEqual(['jf-123']);
		expect(queued).toEqual([]);
	});

	it('removes a confirmed one gone two checks in a row, sending nothing and not signing out', async () => {
		server({ kind: 'audiobookshelf' }, { url: 'https://abs.example.com/', stableId: null });
		sent('https://abs.example.com');
		onAccount();
		await refresh();
		expect(rows.size).toBe(1);
		expect(confirmed()).toEqual(['https://abs.example.com']);
		await refresh();
		expect(rows.size).toBe(0);
		expect(confirmed()).toEqual([]);
		expect(queued).toEqual([]);
		expect(apiCalls()).toEqual(['GET', 'GET']);
		// No logout sent to the server itself.
		expect(requests.filter((r) => r.url.includes('abs.example.com'))).toEqual([]);
	});

	it('keeps one gone once, then listed again', async () => {
		server();
		sent('jf-123');
		onAccount();
		await refresh();
		onAccount('jf-123');
		await refresh();
		onAccount();
		await refresh();
		expect(rows.size).toBe(1);
	});

	it('sends one the account never listed, once per launch', async () => {
		server();
		sent();
		answer = (method) =>
			method === 'GET'
				? { status: 200, body: { integrations: [] } }
				: { status: 422, body: { message: 'bad url', error: 'invalid_request' } };
		await refresh();
		expect(queued.map((q) => q.taskID)).toEqual(['integration:jf-123']);
		queued.length = 0;
		await refresh();
		expect(queued).toEqual([]);
		expect(rows.size).toBe(1);
	});

	it('checks at most every 5 minutes', async () => {
		server();
		sent('jf-123');
		onAccount('jf-123');
		await sync.removeServersGoneFromAccount(clock);
		await sync.removeServersGoneFromAccount(clock + 60_000);
		expect(apiCalls()).toEqual(['GET']);
	});

	it('removes nothing when a server changes while the list is read', async () => {
		server();
		sent('jf-123');
		onAccount();
		await refresh();
		const read = answer;
		answer = (method) => {
			void sync.queueServerSync('jf-999', 'jellyfin');
			return read(method);
		};
		await refresh();
		expect(rows.size).toBe(1);
	});

	it('checks past library tasks: only a server change or a paused account holds it', async () => {
		server();
		sent('jf-123');
		queued.push({ jobType: 'update', payload: {}, taskID: 'update:x' });
		onAccount('jf-123');
		await refresh();
		expect(apiCalls()).toEqual(['GET']);
		requests.length = 0;
		queued.length = 0;
		queued.push({
			jobType: 'update',
			payload: {},
			taskID: 'u',
			pause: 'account',
			queueKey: 'library'
		} as never);
		await refresh();
		expect(requests).toEqual([]);
	});

	it('checks nothing while a server change waits to be sent', async () => {
		server();
		sent('jf-123');
		queued.push({ jobType: 'sync_integration', payload: {}, taskID: 'integration:jf-9' });
		onAccount();
		await refresh();
		await refresh();
		expect(rows.size).toBe(1);
		expect(requests).toEqual([]);
	});

	it('counts a host listed under another provider spelling, or with no url, as there', async () => {
		server();
		sent('jf-123');
		for (const entry of [
			{ hostId: 'JF-123', providerName: 'Jellyfin', url: 'https://jf.example.com' },
			{ hostId: 'jf-123', providerName: 'jellyfin' }
		]) {
			answer = () => ({ status: 200, body: { integrations: [entry] } });
			await refresh();
			await refresh();
		}
		expect(rows.size).toBe(1);
		expect(confirmed()).toEqual(['jf-123']);
	});

	it('takes a 200 that isn’t a list for a failed read', async () => {
		server();
		sent('jf-123');
		for (const body of ['<html>Sign in to the Wi-Fi</html>', {}, { integrations: null }]) {
			answer = () => ({ status: 200, body });
			await refresh();
		}
		expect(rows.size).toBe(1);
		expect(confirmed()).toEqual(['jf-123']);
		expect(queued).toEqual([]);
	});

	it('checks past a parked task, and right after the queue empties', async () => {
		server();
		sent('jf-123');
		queued.push({ jobType: 'sync_integration', payload: {}, taskID: 'integration:jf-9' });
		onAccount('jf-123');
		await sync.removeServersGoneFromAccount(clock);
		expect(requests).toEqual([]);
		(queued[0] as { status?: string }).status = 'FAILED';
		await sync.removeServersGoneFromAccount(clock + 1000);
		expect(apiCalls()).toEqual(['GET']);
	});

	it('changes nothing when the list can’t be read, or the API lacks the route', async () => {
		server();
		sent('jf-123');
		for (const a of [{ status: 500 }, NO_ROUTE, { status: 500 }]) {
			answer = () => a;
			await refresh();
		}
		expect(rows.size).toBe(1);
		expect(queued).toEqual([]);
		expect(confirmed()).toEqual(['jf-123']);
	});

	it('does nothing without Lite or Pro, and sends again once back', async () => {
		server();
		sent('jf-123');
		tier = Tier.FREE;
		await refresh();
		expect(storage.has(SENT)).toBe(false);
		expect(requests).toEqual([]);
	});
});

describe('a server’s uuid', () => {
	const OTHER = 'b0000000-0000-4000-8000-000000000002';
	const login = { token: 't', userId: 'u1', username: 'reader', name: 'reader', stableId: null };
	const putAnswers = (...answers: { status: number; body?: unknown }[]) =>
		(answer = (method) => (method === 'PUT' ? answers.shift()! : { status: 200, body: {} }));

	it('gives one set of uuids to readers at the same moment', async () => {
		server({ id: 'c1' }, { uuid: undefined });
		server({ id: 'c2', accountId: 'u2', createdAt: 2 }, { uuid: undefined });
		const [a, b] = await Promise.all([servers.listServers(), servers.listServers()]);
		const stored = rows.get('c1')!.server!.uuid;
		expect(a.map((c) => c.server!.uuid)).toEqual([stored, stored]);
		expect(b.map((c) => c.server!.uuid)).toEqual([stored, stored]);
	});

	it('gives rows saved before uuids one each per host, kept from then on', async () => {
		server({ id: 'c1' }, { uuid: undefined });
		server({ id: 'c2', accountId: 'u2', createdAt: 2 }, { uuid: undefined });
		server({ id: 'c3', createdAt: 3 }, { uuid: undefined, stableId: 'jf-9' });
		await servers.listServers();
		const [a, b, c] = ['c1', 'c2', 'c3'].map((id) => rows.get(id)!.server!.uuid!);
		expect(a).toMatch(UUID_RE);
		expect(b).toBe(a);
		expect(c).not.toBe(a);
		await servers.listServers();
		expect(rows.get('c1')!.server!.uuid).toBe(a);
	});

	it('is new on first connect, and kept signing in again at the same hostId', async () => {
		const first = await servers.saveServer({
			kind: 'jellyfin',
			url: 'https://jf.example.com/',
			name: 'Home',
			login,
			probeStableId: 'jf-123',
			headers: {}
		});
		expect(first.server!.uuid).toMatch(UUID_RE);
		const again = await servers.saveServer({
			kind: 'jellyfin',
			url: 'https://jf.example.com/',
			name: 'Home',
			login: { ...login, token: 't2' },
			probeStableId: 'jf-123',
			headers: {},
			replacingId: first.id
		});
		expect(again.server!.uuid).toBe(first.server!.uuid);
	});

	it('is new when signing in again lands on another hostId', async () => {
		server({ kind: 'audiobookshelf' }, { url: 'https://abs.example.com/', stableId: null });
		const moved = await servers.saveServer({
			kind: 'audiobookshelf',
			url: 'https://abs.tailnet.example.com/',
			name: 'Home',
			login: { ...login, userId: 'u1' },
			probeStableId: null,
			headers: {},
			replacingId: 'c1'
		});
		expect(moved.server!.uuid).toMatch(UUID_RE);
		expect(moved.server!.uuid).not.toBe(UUID);
	});

	it('takes the account entry’s uuid when restoring the same hostId only', async () => {
		const restored = await servers.saveServer({
			kind: 'jellyfin',
			url: 'https://jf.example.com/',
			name: 'Home',
			login,
			probeStableId: 'jf-123',
			headers: {},
			restored: { uuid: OTHER.toUpperCase(), hostId: 'JF-123' }
		});
		expect(restored.server!.uuid).toBe(OTHER);
		// Another account here on the same server takes it too.
		server({ id: 'c9', accountId: 'u9' }, { uuid: UUID });
		await servers.saveServer({
			kind: 'jellyfin',
			url: 'https://jf.example.com/',
			name: 'Home',
			login: { ...login, userId: 'u2', username: 'other' },
			probeStableId: 'jf-123',
			headers: {},
			restored: { uuid: OTHER, hostId: 'jf-123' }
		});
		expect(rows.get('c9')!.server!.uuid).toBe(OTHER);
		const elsewhere = await servers.saveServer({
			kind: 'jellyfin',
			url: 'https://jf-new.example.com/',
			name: 'New',
			login,
			probeStableId: 'jf-new',
			headers: {},
			restored: { uuid: UUID, hostId: 'jf-old' }
		});
		expect(elsewhere.server!.uuid).not.toBe(UUID);
	});

	it('adopts the uuid the account kept, on every connection under the host, sending nothing', async () => {
		server({ id: 'c1' });
		server({ id: 'c2', accountId: 'u2', createdAt: 2 });
		putAnswers({
			status: 200,
			body: {
				integration: {
					uuid: OTHER.toUpperCase(),
					hostId: 'jf-123',
					providerName: 'jellyfin',
					url: 'https://jf.example.com'
				}
			}
		});
		await sync.runIntegrationTask(task('jf-123'));
		expect(rows.get('c1')!.server!.uuid).toBe(OTHER);
		expect(rows.get('c2')!.server!.uuid).toBe(OTHER);
		expect(queued).toEqual([]);
	});

	it('keeps its uuid when the account answers the same one in another case', async () => {
		server();
		putAnswers({
			status: 200,
			body: {
				integration: {
					uuid: UUID.toUpperCase(),
					hostId: 'jf-123',
					providerName: 'jellyfin',
					url: 'https://jf.example.com'
				}
			}
		});
		await sync.runIntegrationTask(task('jf-123'));
		expect(rows.get('c1')!.server!.uuid).toBe(UUID);
	});

	it('on uuid_conflict, takes a new uuid and sends once more', async () => {
		server();
		const conflict = { status: 409, body: { message: 'taken', error: 'uuid_conflict' } };
		putAnswers(conflict, { status: 200, body: {} });
		await sync.runIntegrationTask(task('jf-123'));
		const puts = requests.filter((r) => r.method === 'PUT');
		expect(puts).toHaveLength(2);
		const fresh = rows.get('c1')!.server!.uuid!;
		expect(fresh).toMatch(UUID_RE);
		expect(fresh).not.toBe(UUID);
		expect(puts[1].body).toMatchObject({ uuid: fresh });
	});

	it('drops the task on a second uuid_conflict', async () => {
		server();
		const conflict = { status: 409, body: { message: 'taken', error: 'uuid_conflict' } };
		putAnswers(conflict, conflict);
		await expect(sync.runIntegrationTask(task('jf-123'))).resolves.toBeUndefined();
		expect(requests.filter((r) => r.method === 'PUT')).toHaveLength(2);
	});
});
