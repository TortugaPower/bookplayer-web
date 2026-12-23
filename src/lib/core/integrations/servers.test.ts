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

const { checkServer, removeServer, saveServer, serverAuth } = await import('./servers');

/** A JWT expiring `minutes` from now, signature unchecked. */
function jwt(minutes: number, name = 'a'): string {
	const payload = { userId: 'u1', name, exp: Math.floor(Date.now() / 1000 + minutes * 60) };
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

describe('removing a server', () => {
	it('refreshes a token about to expire first, then ends the session with the new pair', async () => {
		const fresh = jwt(60, 'b');
		save(jwt(2), 'r1');
		appFetch.mockImplementation(async (url) =>
			url.endsWith('auth/refresh')
				? reply({ user: { accessToken: fresh, refreshToken: 'r2' } })
				: reply({})
		);
		await removeServer('s1');
		// Gone at once: the sign-out runs in the background.
		expect(rows.has('s1')).toBe(false);
		await vi.waitFor(() => expect(sent('logout')).toBeDefined());
		expect(sent('auth/refresh')?.['x-refresh-token']).toBe('r1');
		expect(sent('logout')).toMatchObject({
			Authorization: `Bearer ${fresh}`,
			'x-refresh-token': 'r2'
		});
	});

	it('still signs out with what it has when that refresh fails', async () => {
		const old = jwt(2);
		save(old, 'r1');
		appFetch.mockImplementation(async (url) =>
			url.endsWith('auth/refresh') ? reply({}, 500) : reply({})
		);
		await removeServer('s1');
		await vi.waitFor(() => expect(sent('logout')).toBeDefined());
		expect(sent('logout')).toMatchObject({
			Authorization: `Bearer ${old}`,
			'x-refresh-token': 'r1'
		});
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
		save('legacy-token');
		appFetch.mockResolvedValue(reply({}));
		const access = jwt(60);
		const row = await saveServer(input({ token: access, refreshToken: 'r1' }));
		expect(row).toMatchObject({ id: 's1', token: access, refreshToken: 'r1' });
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
		expect(await checkServer(c)).toEqual({ state: 'error', detail: 'HTTP 403' });
		expect(rows.get('s1')?.server?.expired).toBeFalsy();
	});

	it('a 401 marks it expired', async () => {
		const c = save('legacy-token');
		appFetch.mockResolvedValue(reply({}, 401));
		expect(await checkServer(c)).toEqual({ state: 'expired' });
		expect(rows.get('s1')?.server?.expired).toBe(true);
	});
});
