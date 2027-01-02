import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from './connections';

const rows = new Map<string, Connection>();
vi.mock('../db', () => ({
	getStore: async () => ({
		get: async (_: string, id: string) => rows.get(id),
		getAll: async () => [...rows.values()],
		getByIndex: async (_: string, __: string, kind: string) =>
			[...rows.values()].filter((r) => r.kind === kind),
		put: async (_: string, row: Connection) => void rows.set(row.id, row),
		delete: async (_: string, id: string) => void rows.delete(id)
	})
}));
// Sealed as is: what's stored reads back as the token.
vi.mock('../auth/session', () => ({
	sealSecret: async (s: string) => s,
	openSecret: async (s: string) => s
}));
const appFetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
vi.mock('../net', () => ({ appFetch }));
vi.mock('../platform', () => ({ isTauri: () => false }));

const {
	checkServer,
	hostIdFor,
	removeServer,
	renewUnusedSessions,
	saveServer,
	serverAuth,
	serversForResource
} = await import('./servers');

/** A JWT of an hour, expiring `minutes` from now, signature unchecked. */
function jwt(minutes: number, name = 'a'): string {
	const exp = Math.floor(Date.now() / 1000 + minutes * 60);
	const payload = { userId: 'u1', name, iat: exp - 3600, exp };
	const b64 = btoa(JSON.stringify(payload))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');
	return `eyJhbGciOiJIUzI1NiJ9.${b64}.sig`;
}

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function save(token: string, refreshToken?: string | null, kind = 'audiobookshelf'): Connection {
	const c: Connection = {
		id: 's1',
		kind: kind as Connection['kind'],
		name: 'ana',
		accountId: 'u1',
		token,
		...(refreshToken !== undefined ? { refreshToken } : {}),
		createdAt: 0,
		server: {
			url: 'https://abs.test/',
			username: 'ana',
			stableId: null,
			selectedLibraryId: null,
			headers: null
		}
	};
	rows.set(c.id, c);
	return c;
}

/** The request made to `path`, with its headers. */
function sent(path: string) {
	const call = appFetch.mock.calls.find(([url]) => url === `https://abs.test/${path}`);
	return call ? (call[1].headers as Record<string, string>) : undefined;
}

beforeEach(() => {
	rows.clear();
	appFetch.mockReset();
});

describe('the servers that may have a book', () => {
	/** A server saved before, when every Audiobookshelf got the same id. */
	function saved(id: string, url: string, kind = 'audiobookshelf', stableId = 'server-settings') {
		const c = save('t', null, kind);
		rows.delete(c.id);
		const row = { ...c, id, server: { ...c.server!, url, stableId } };
		rows.set(id, row);
		return row;
	}
	const ids = async (providerName: string, hostId: string | null) => {
		const r = await serversForResource({ providerName, hostId });
		return [r.servers.map((c) => c.id), r.known];
	};

	it('tells two Audiobookshelf servers apart by their address', async () => {
		const home = saved('home', 'https://Home.test:443/');
		const friend = saved('friend', 'https://friend.test/abs/');
		expect(hostIdFor(home)).toBe('https://home.test');
		expect(await ids('audiobookshelf', hostIdFor(home))).toEqual([['home'], true]);
		expect(await ids('audiobookshelf', hostIdFor(friend))).toEqual([['friend'], true]);
	});

	it("are all the Audiobookshelf ones when the book's isn't here: it may have moved", async () => {
		saved('home', 'https://home.test/');
		saved('friend', 'https://friend.test/');
		saved('jelly', 'https://jelly.test/', 'jellyfin', 'guid-1');
		for (const host of ['https://old.test', null])
			expect(await ids('audiobookshelf', host)).toEqual([['home', 'friend'], false]);
		// A link made here when they all shared an id: one of them does have it.
		expect(await ids('audiobookshelf', 'server-settings')).toEqual([['home', 'friend'], true]);
	});

	it("are never a second person's account on one server, whose place would be overwritten", async () => {
		const home = saved('home', 'https://home.test/');
		saved('bob', 'https://Home.test:443/');
		saved('friend', 'https://friend.test/');
		for (const host of ['server-settings', 'https://old.test'])
			expect((await ids('audiobookshelf', host))[0]).toEqual(['home', 'friend']);
		expect((await ids('audiobookshelf', hostIdFor(home)))[0]).toEqual(['home']);
	});

	it("are only the book's own for Jellyfin, whose ids two servers can share", async () => {
		const jelly = saved('jelly', 'https://jelly.test/', 'jellyfin', 'GUID-1');
		expect(hostIdFor(jelly)).toBe('GUID-1');
		expect(await ids('jellyfin', 'guid-1')).toEqual([['jelly'], true]);
		expect(await ids('jellyfin', 'https://jelly.test')).toEqual([['jelly'], true]);
		expect(await ids('jellyfin', 'guid-2')).toEqual([[], false]);
	});
});

describe('removing a server', () => {
	it("doesn't wait for a server that's gone", async () => {
		save('legacy-token');
		appFetch.mockReturnValue(new Promise(() => {}));
		await removeServer('s1');
		expect(rows.has('s1')).toBe(false);
	});

	it('ends its session with the refresh token, even once the access token expired', async () => {
		save(jwt(-10), 'r1');
		appFetch.mockResolvedValue(reply({}));
		await removeServer('s1');
		// Gone at once: the sign-out runs in the background.
		expect(rows.has('s1')).toBe(false);
		await vi.waitFor(() => expect(sent('logout')).toBeDefined());
		expect(sent('logout')?.['x-refresh-token']).toBe('r1');
		expect(appFetch).toHaveBeenCalledTimes(1);
	});
});

describe('opening the app', () => {
	const day = 24 * 60;

	it('renews a session nothing used for a day, so it never runs out', async () => {
		const c = save(jwt(60 - day), 'r1');
		c.server!.headers = JSON.stringify({ 'X-Proxy': 'p' });
		const fresh = jwt(60, 'b');
		appFetch.mockResolvedValue(reply({ user: { accessToken: fresh, refreshToken: 'r2' } }));
		await renewUnusedSessions();
		await vi.waitFor(() =>
			expect(rows.get('s1')).toMatchObject({ token: fresh, refreshToken: 'r2' })
		);
		expect(sent('auth/refresh')).toMatchObject({ 'x-refresh-token': 'r1', 'X-Proxy': 'p' });
	});

	it('leaves alone one used since, and a server without sessions', async () => {
		save(jwt(61 - day), 'r1');
		await renewUnusedSessions();
		save('legacy-token');
		await renewUnusedSessions();
		await new Promise((r) => setTimeout(r));
		expect(appFetch).not.toHaveBeenCalled();
	});

	it("says nothing of a server that's away, and keeps its session", async () => {
		const old = jwt(60 - day);
		save(old, 'r1');
		appFetch.mockRejectedValue(new TypeError('Failed to fetch'));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await renewUnusedSessions();
		await vi.waitFor(() => expect(warn).toHaveBeenCalled());
		expect(rows.get('s1')).toMatchObject({ token: old, refreshToken: 'r1' });
		expect(rows.get('s1')?.server?.expired).toBeFalsy();
		warn.mockRestore();
	});
});

describe('saving a sign-in', () => {
	const input = (login: { token: string; refreshToken?: string | null }) => ({
		kind: 'audiobookshelf' as const,
		url: 'https://abs.test/',
		name: 'ana',
		login: { userId: 'u1', username: 'ana', name: null, stableId: null, ...login },
		probeStableId: null,
		headers: {}
	});

	it('keeps the session, and ends the legacy one it replaces', async () => {
		// Its server moved to 3.0.0, which refuses that token.
		save('legacy-token').server!.expired = true;
		appFetch.mockResolvedValue(reply({}));
		const access = jwt(60);
		const row = await saveServer(input({ token: access, refreshToken: 'r1' }));
		expect(row).toMatchObject({
			id: 's1',
			token: access,
			refreshToken: 'r1',
			server: { expired: false }
		});
		await vi.waitFor(() => expect(sent('logout')).toBeDefined());
		expect(sent('logout')?.Authorization).toBe('Bearer legacy-token');
		expect(sent('logout')?.['x-refresh-token']).toBeUndefined();
	});

	it('stores no session for a server older than 2.26', async () => {
		const row = await saveServer(input({ token: 'legacy-token' }));
		expect(row.refreshToken).toBeNull();
	});
});

describe('auth for calls', () => {
	it('has a current token, and another one after the server refuses it', async () => {
		const [first, second] = [jwt(60, 'first'), jwt(60, 'second')];
		const c = save(jwt(2), 'r1');
		appFetch
			.mockResolvedValueOnce(reply({ user: { accessToken: first, refreshToken: 'r2' } }))
			.mockResolvedValueOnce(reply({ user: { accessToken: second, refreshToken: 'r3' } }));
		const auth = await serverAuth(c);
		expect(auth.token).toBe(first);
		expect(await auth.renew?.(first)).toBe(second);
	});

	it('can renew only an Audiobookshelf connection that has a session', async () => {
		expect((await serverAuth(save(jwt(60), 'r1'))).renew).toBeTypeOf('function');
		expect((await serverAuth(save('legacy-token'))).renew).toBeUndefined();
		expect((await serverAuth(save('jf-token', null, 'jellyfin'))).renew).toBeUndefined();
	});
});

describe('checking a server', () => {
	it("a 403 is an error, and doesn't mark the sign-in expired", async () => {
		const c = save('legacy-token');
		appFetch.mockResolvedValue(reply({}, 403));
		expect(await checkServer(c)).toMatchObject({ state: 'error' });
		expect(rows.get('s1')?.server?.expired).toBeFalsy();
	});

	it('a 401 marks it expired', async () => {
		const c = save('legacy-token');
		appFetch.mockResolvedValue(reply({}, 401));
		expect(await checkServer(c)).toEqual({ state: 'expired' });
		expect(rows.get('s1')?.server?.expired).toBe(true);
	});

	it("is unreachable, not expired, when an expired token can't be refreshed", async () => {
		const c = save(jwt(-10), 'r1');
		appFetch.mockRejectedValue(new TypeError('Failed to fetch'));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await checkServer(c)).toMatchObject({ state: 'unreachable' });
		expect(rows.get('s1')?.server?.expired).toBeFalsy();
		warn.mockRestore();
	});
});
