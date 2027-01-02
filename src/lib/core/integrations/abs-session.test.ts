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

const { absAccessToken, absTokenAfterRejecting, tokenTimes } = await import('./abs-session');
const { onConnectionsChange } = await import('./connections');
const { UnreachableError } = await import('./media-servers');

/** A JWT of an hour, expiring `minutes` from now, signature unchecked. */
function jwt(minutes: number, name = 'a'): string {
	const exp = Math.floor(Date.now() / 1000 + minutes * 60);
	const payload = { userId: 'u1', type: 'access', name, iat: exp - 3600, exp };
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

vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
vi.spyOn(console, 'warn').mockImplementation(() => {});

beforeEach(() => {
	rows.clear();
	appFetch.mockReset();
});

describe('reading the times of a token', () => {
	it('reads when it was issued and when it expires', () => {
		const { issued, expires } = tokenTimes(jwt(60))!;
		expect(Math.abs(expires - (Date.now() + 3_600_000))).toBeLessThan(2000);
		expect(expires - issued).toBe(3_600_000);
	});

	it("reads a token with the characters of base64url, from a name like Chloé's", () => {
		const utf8 = String.fromCharCode(...new TextEncoder().encode('{"us":"Chloé","exp":2}'));
		const payload = btoa(utf8).replace(/\+/g, '-').replace(/\//g, '_');
		expect(payload).toMatch(/[-_]/);
		expect(tokenTimes(`h.${payload}.s`)).toEqual({ issued: 0, expires: 2000 });
	});

	it('a token that is not a JWT never expires', () => {
		expect(tokenTimes('legacy-token')).toBeNull();
		expect(tokenTimes('a.not-base64-json.c')).toBeNull();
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

	it("waits for another tab's refresh, and uses its token", async () => {
		const stale = save(jwt(-10));
		const fresh = jwt(60, 'fresh');
		let done!: () => void;
		const otherTab = navigator.locks.request(
			'abs-refresh:s1',
			() => new Promise<void>((resolve) => (done = resolve))
		);
		await vi.waitFor(() => expect(done).toBeDefined());
		const token = absAccessToken(stale, headers);
		await new Promise((r) => setImmediate(r));
		save(fresh, 'r2');
		done();
		await otherTab;
		expect(await token).toBe(fresh);
		// Sent twice, the refresh token would end the session on a server before 2.35.0.
		expect(appFetch).not.toHaveBeenCalled();
	});

	it('a refused refresh ends the session and shows the server as expired', async () => {
		appFetch.mockResolvedValueOnce(reply({ error: 'Invalid refresh token' }, 401));
		const changed = vi.fn();
		const off = onConnectionsChange(changed);
		expect(await absAccessToken(save(jwt(1)), headers)).toBeNull();
		off();
		// The pages on screen show it.
		expect(changed).toHaveBeenCalled();
		expect(rows.get('s1')?.refreshToken).toBeNull();
		expect(rows.get('s1')?.server?.expired).toBe(true);
	});

	it("goes on with one that's still good when it couldn't be refreshed ahead of time", async () => {
		const old = jwt(1);
		appFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		expect(await absAccessToken(save(old), headers)).toBe(old);
		expect(rows.get('s1')).toMatchObject({ token: old, refreshToken: 'r1' });
	});

	it.each([
		['away', () => Promise.reject(new TypeError('Failed to fetch'))],
		['failing', async () => reply({}, 502)],
		['behind a proxy that refuses', async () => reply({}, 403)]
	])('fails for an expired one when the server is %s, and keeps the session', async (_, answer) => {
		const old = jwt(-10);
		appFetch.mockImplementationOnce(answer);
		await expect(absAccessToken(save(old), headers)).rejects.toBeInstanceOf(UnreachableError);
		expect(rows.get('s1')).toMatchObject({ token: old, refreshToken: 'r1' });
		expect(rows.get('s1')?.server?.expired).toBeUndefined();
	});

	it('waits for a slow server as long as the caller can, and saves its answer all the same', async () => {
		const c = save(jwt(-10));
		const fresh = jwt(60, 'fresh');
		let answer!: (r: Response) => void;
		appFetch.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const first = absAccessToken(c, headers, 5_000);
		first.catch(() => {});
		await vi.advanceTimersByTimeAsync(4_900);
		const second = absAccessToken(c, headers);
		await vi.advanceTimersByTimeAsync(200);
		await expect(first).rejects.toBeInstanceOf(UnreachableError);
		// By the time it answers it has replaced the refresh token: losing that is being signed out.
		answer(reply({ user: { accessToken: fresh, refreshToken: 'r2' } }));
		expect(await second).toBe(fresh);
		expect(rows.get('s1')).toMatchObject({ token: fresh, refreshToken: 'r2' });
		expect(appFetch).toHaveBeenCalledTimes(1);
	});
});

describe('after a 401', () => {
	it('refreshes even a token that looks good: the server refused it', async () => {
		const rejected = jwt(30);
		const fresh = jwt(60, 'fresh');
		const c = save(rejected);
		appFetch.mockResolvedValueOnce(reply({ user: { accessToken: fresh, refreshToken: 'r2' } }));
		expect(await absTokenAfterRejecting(c, rejected, headers)).toBe(fresh);
	});

	it("throws when it couldn't refresh now: the session may be fine", async () => {
		const c = save(jwt(1));
		appFetch.mockResolvedValueOnce(reply({}, 502));
		const renewed = absTokenAfterRejecting(c, jwt(1), headers);
		await expect(renewed).rejects.toBeInstanceOf(UnreachableError);
		expect(rows.get('s1')?.refreshToken).toBe('r1');
		expect(rows.get('s1')?.server?.expired).toBeUndefined();
	});

	it('nothing to retry with without a session', async () => {
		expect(await absTokenAfterRejecting(save('legacy', null), 'legacy', headers)).toBeNull();
		expect(appFetch).not.toHaveBeenCalled();
	});
});
