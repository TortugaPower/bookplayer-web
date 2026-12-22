import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from './connections';

const rows = new Map<string, Connection>();
vi.mock('../db', () => ({
	getStore: async () => ({
		get: async (_: string, id: string) => rows.get(id),
		put: async (_: string, row: Connection) => void rows.set(row.id, row)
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

const { absAccessToken, absTokenAfterRejecting, tokenExpiry } = await import('./abs-session');

/** A JWT expiring `minutes` from now, signature unchecked. */
function jwt(minutes: number, name = 'a'): string {
	const payload = {
		userId: 'u1',
		type: 'access',
		name,
		exp: Math.floor(Date.now() / 1000 + minutes * 60)
	};
	const b64 = btoa(JSON.stringify(payload))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');
	return `eyJhbGciOiJIUzI1NiJ9.${b64}.sig`;
}

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const headers = { 'X-Proxy': 'p' };

function save(token: string, refreshToken: string | null = 'r1'): Connection {
	const c: Connection = {
		id: 's1',
		kind: 'audiobookshelf',
		name: 'ana',
		accountId: 'u1',
		token,
		refreshToken,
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

// Only the clock: each test starts past the minute a refresh holds off another.
vi.useFakeTimers({ toFake: ['Date'] });

beforeEach(() => {
	rows.clear();
	appFetch.mockReset();
	vi.setSystemTime(Date.now() + 2 * 60_000);
});

describe('reading when a token expires', () => {
	it('reads exp from the payload', () => {
		const exp = tokenExpiry(jwt(60))!;
		expect(Math.abs(exp - (Date.now() + 3_600_000))).toBeLessThan(2000);
	});

	it('a token that is not a JWT never expires', () => {
		expect(tokenExpiry('legacy-token')).toBeNull();
		expect(tokenExpiry('a.not-base64-json.c')).toBeNull();
	});
});

describe('the token for a call', () => {
	it('uses one with plenty of time as it is', async () => {
		const token = jwt(30);
		expect(await absAccessToken(save(token), headers)).toBe(token);
		expect(appFetch).not.toHaveBeenCalled();
	});

	it('uses a legacy token as it is', async () => {
		expect(await absAccessToken(save('legacy', null), headers)).toBe('legacy');
		expect(appFetch).not.toHaveBeenCalled();
	});

	it('refreshes one with under 5 minutes left and saves the new pair', async () => {
		const fresh = jwt(60, 'fresh');
		appFetch.mockResolvedValueOnce(reply({ user: { accessToken: fresh, refreshToken: 'r2' } }));
		expect(await absAccessToken(save(jwt(4)), headers)).toBe(fresh);
		const [url, init] = appFetch.mock.calls[0];
		const sent = init.headers as Record<string, string>;
		expect(url).toBe('https://abs.test/auth/refresh');
		expect(sent['x-refresh-token']).toBe('r1');
		expect(sent['X-Proxy']).toBe('p');
		expect(sent.Authorization).toBeUndefined();
		expect(rows.get('s1')).toMatchObject({ token: fresh, refreshToken: 'r2' });
	});

	it('keeps the refresh token when the answer has none', async () => {
		appFetch.mockResolvedValueOnce(reply({ user: { accessToken: jwt(60) } }));
		await absAccessToken(save(jwt(1)), headers);
		expect(rows.get('s1')?.refreshToken).toBe('r1');
	});

	it("doesn't refresh again within a minute, even a new token that looks about to expire", async () => {
		// A clock running ahead, or a server handing out tokens of a few minutes.
		const short = jwt(2, 'short');
		appFetch.mockResolvedValue(reply({ user: { accessToken: short, refreshToken: 'r2' } }));
		expect(await absAccessToken(save(jwt(1)), headers)).toBe(short);
		expect(await absAccessToken(rows.get('s1')!, headers)).toBe(short);
		expect(appFetch).toHaveBeenCalledTimes(1);
	});

	it('within that minute, hands out the stored token, not the stale one a caller kept', async () => {
		const stale = save(jwt(1));
		const fresh = jwt(60, 'fresh');
		appFetch.mockResolvedValue(reply({ user: { accessToken: fresh, refreshToken: 'r2' } }));
		// A download batch keeps its copy of the connection for every file.
		expect(await absAccessToken(stale, headers)).toBe(fresh);
		expect(await absAccessToken(stale, headers)).toBe(fresh);
		expect(appFetch).toHaveBeenCalledTimes(1);
	});

	it("doesn't wait on an unreachable server again for a while", async () => {
		const old = jwt(1);
		const c = save(old);
		appFetch.mockRejectedValue(new TypeError('Failed to fetch'));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await absAccessToken(c, headers)).toBe(old);
		expect(await absAccessToken(c, headers)).toBe(old);
		expect(appFetch).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it("uses the token a renewal saved, not the caller's older copy", async () => {
		const copy = save(jwt(30, 'refused'));
		// A 401 elsewhere renewed it since.
		const renewed = jwt(60, 'renewed');
		save(renewed, 'r2');
		expect(await absAccessToken(copy, headers)).toBe(renewed);
		expect(appFetch).not.toHaveBeenCalled();
	});

	it('two calls at once make one refresh', async () => {
		const fresh = jwt(60, 'fresh');
		appFetch.mockResolvedValue(reply({ user: { accessToken: fresh, refreshToken: 'r2' } }));
		const c = save(jwt(2));
		expect(await Promise.all([absAccessToken(c, headers), absAccessToken(c, headers)])).toEqual([
			fresh,
			fresh
		]);
		expect(appFetch).toHaveBeenCalledTimes(1);
	});

	it('uses what another tab already refreshed', async () => {
		const stale = save(jwt(2));
		const fresh = jwt(60, 'fresh');
		save(fresh, 'r2');
		expect(await absAccessToken(stale, headers)).toBe(fresh);
		expect(appFetch).not.toHaveBeenCalled();
	});

	it('a refused refresh ends the session and shows the server as expired', async () => {
		const old = jwt(1);
		appFetch.mockResolvedValueOnce(reply({ error: 'Invalid refresh token' }, 401));
		expect(await absAccessToken(save(old), headers)).toBe(old);
		expect(rows.get('s1')?.refreshToken).toBeNull();
		expect(rows.get('s1')?.server?.expired).toBe(true);
	});

	it('a network error keeps the session and the token', async () => {
		const old = jwt(1);
		appFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await absAccessToken(save(old), headers)).toBe(old);
		expect(rows.get('s1')).toMatchObject({ token: old, refreshToken: 'r1' });
		expect(rows.get('s1')?.server?.expired).toBeUndefined();
		warn.mockRestore();
	});

	it('a 5xx keeps the session', async () => {
		appFetch.mockResolvedValueOnce(reply({}, 502));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await absAccessToken(save(jwt(1)), headers);
		expect(rows.get('s1')?.refreshToken).toBe('r1');
		warn.mockRestore();
	});
});

describe('after a 401', () => {
	it('refreshes even a token that looks good: the server refused it', async () => {
		const rejected = jwt(30);
		const fresh = jwt(60, 'fresh');
		save(rejected);
		appFetch.mockResolvedValueOnce(reply({ user: { accessToken: fresh, refreshToken: 'r2' } }));
		expect(await absTokenAfterRejecting('s1', rejected, headers)).toBe(fresh);
	});

	it("throws when it couldn't refresh now: the session may be fine", async () => {
		save(jwt(1));
		appFetch.mockResolvedValueOnce(reply({}, 502));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await expect(absTokenAfterRejecting('s1', jwt(1), headers)).rejects.toMatchObject({
			status: 502
		});
		expect(rows.get('s1')?.refreshToken).toBe('r1');
		expect(rows.get('s1')?.server?.expired).toBeUndefined();
		warn.mockRestore();
	});

	it('nothing to retry with without a session', async () => {
		save('legacy', null);
		expect(await absTokenAfterRejecting('s1', 'legacy', headers)).toBeNull();
		expect(appFetch).not.toHaveBeenCalled();
	});
});
