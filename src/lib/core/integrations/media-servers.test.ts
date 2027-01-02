import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerAuth } from './media-servers';

const appFetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
vi.mock('../net', () => ({ appFetch }));
vi.mock('../platform', () => ({ isTauri: () => false }));

const {
	SessionExpiredError,
	UnreachableError,
	absRefresh,
	absSignInTokens,
	audiobookshelf,
	jellyfin
} = await import('./media-servers');

const reply = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sent = (n = 0) => {
	const [url, init] = appFetch.mock.calls[n];
	return { url, headers: init.headers as Record<string, string> };
};
const base = { url: 'https://abs.test/', headers: { 'X-Proxy': 'p' } };

beforeEach(() => appFetch.mockReset());

describe('Audiobookshelf sign-in', () => {
	const login = async (user: Record<string, unknown>) => {
		appFetch.mockResolvedValueOnce(reply({ user: { id: 'u1', username: 'ana', ...user } }));
		return audiobookshelf.login({ ...base, token: null }, 'ana', 'pw');
	};

	it('3.0.0: takes the access and refresh tokens (no legacy token)', async () => {
		const r = await login({ accessToken: 'a', refreshToken: 'r' });
		expect(r.token).toBe('a');
		expect(r.refreshToken).toBe('r');
	});

	it('2.26 to 2.x: takes the access token over the legacy one', async () => {
		const r = await login({ token: 'legacy', accessToken: 'a', refreshToken: 'r' });
		expect(r.token).toBe('a');
		expect(r.refreshToken).toBe('r');
	});

	it('older than 2.26: the legacy token, no session', async () => {
		const r = await login({ token: 'legacy' });
		expect(r.token).toBe('legacy');
		expect(r.refreshToken).toBeNull();
	});

	it('takes empty strings for missing', () => {
		expect(absSignInTokens({ token: 'legacy', accessToken: '', refreshToken: '' })).toEqual({
			accessToken: 'legacy',
			refreshToken: null
		});
		expect(absSignInTokens({ token: '', accessToken: '' })).toBeNull();
	});

	it('fails with no token at all', async () => {
		await expect(login({})).rejects.toThrow('Audiobookshelf returned no session');
	});

	it('takes no id for the server: every one answers the same', async () => {
		appFetch.mockResolvedValueOnce(
			reply({ user: { id: 'u1', accessToken: 'a' }, serverSettings: { id: 'server-settings' } })
		);
		expect((await audiobookshelf.login({ ...base, token: null }, 'ana', 'pw')).stableId).toBeNull();
	});

	it('asks for the tokens in the answer', async () => {
		await login({ accessToken: 'a', refreshToken: 'r' });
		expect(sent().headers['x-return-tokens']).toBe('true');
	});
});

describe('refreshing', () => {
	it('sends the refresh token and the custom headers, no Authorization', async () => {
		appFetch.mockResolvedValueOnce(reply({ user: { accessToken: 'a2', refreshToken: 'r2' } }));
		expect(await absRefresh(base, 'r1')).toEqual({ accessToken: 'a2', refreshToken: 'r2' });
		const { url, headers } = sent();
		expect(url).toBe('https://abs.test/auth/refresh');
		expect(headers['x-refresh-token']).toBe('r1');
		expect(headers['X-Proxy']).toBe('p');
		expect(headers.Authorization).toBeUndefined();
	});

	it('a refused refresh token is a 401', async () => {
		appFetch.mockResolvedValueOnce(reply({ error: 'Invalid refresh token' }, 401));
		await expect(absRefresh(base, 'r1')).rejects.toMatchObject({ status: 401 });
	});
});

const place = { currentTime: 1, percentCompleted: 1, isFinished: false, lastPlayDate: null };

describe('a 401 on a signed-in call', () => {
	const libraries = reply({ libraries: [{ id: 'l1', name: 'Books', mediaType: 'book' }] });

	it('renews the token and sends it again once', async () => {
		appFetch.mockResolvedValueOnce(reply({}, 401)).mockResolvedValueOnce(libraries);
		const renew = vi.fn(async () => 'new');
		const auth = { ...base, token: 'old', renew };
		expect(await audiobookshelf.libraries(auth)).toEqual([{ id: 'l1', name: 'Books' }]);
		expect(renew).toHaveBeenCalledWith('old');
		expect(sent(0).headers.Authorization).toBe('Bearer old');
		expect(sent(1).headers.Authorization).toBe('Bearer new');
		// Later calls with the same auth use it too.
		expect(auth.token).toBe('new');
	});

	it.each([
		['its files', (a: ServerAuth) => audiobookshelf.streamFiles(a, 'i1')],
		['a page of books', (a: ServerAuth) => audiobookshelf.books(a, 'l1', 0)],
		['an import', (a: ServerAuth) => audiobookshelf.importInfo(a, ['i1'])],
		['the place', (a: ServerAuth) => audiobookshelf.reportProgress(a, 'i1', place)]
	])('sends the new token for %s too', async (_, ask) => {
		appFetch.mockResolvedValueOnce(reply({}, 401)).mockResolvedValueOnce(reply({}));
		await ask({ ...base, token: 'old', renew: async () => 'new' });
		expect(sent(1).headers.Authorization).toBe('Bearer new');
	});

	it('a second 401 means signing in again', async () => {
		appFetch.mockResolvedValueOnce(reply({}, 401)).mockResolvedValueOnce(reply({}, 401));
		const auth = { ...base, token: 'old', renew: async () => 'new' };
		await expect(audiobookshelf.libraries(auth)).rejects.toBeInstanceOf(SessionExpiredError);
		expect(appFetch).toHaveBeenCalledTimes(2);
	});

	it('a session the server ended means signing in again, without a retry', async () => {
		appFetch.mockResolvedValueOnce(reply({}, 401));
		const auth = { ...base, token: 'old', renew: async () => null };
		await expect(audiobookshelf.libraries(auth)).rejects.toBeInstanceOf(SessionExpiredError);
		expect(appFetch).toHaveBeenCalledTimes(1);
	});

	it("a refresh that couldn't be made now fails the call as it is, not as signed out", async () => {
		appFetch.mockResolvedValueOnce(reply({}, 401));
		const down = new UnreachableError('https://abs.test/');
		const auth = { ...base, token: 'old', renew: async () => Promise.reject(down) };
		await expect(audiobookshelf.libraries(auth)).rejects.toBe(down);
	});

	it("a 403 is this user not being allowed: it's not signed out, and nothing is renewed", async () => {
		appFetch.mockResolvedValueOnce(reply({}, 403));
		const renew = vi.fn(async () => 'new');
		const refused = audiobookshelf.libraries({ ...base, token: 'old', renew });
		await expect(refused).rejects.toMatchObject({ status: 403 });
		await expect(refused).rejects.not.toBeInstanceOf(SessionExpiredError);
		expect(renew).not.toHaveBeenCalled();
		expect(appFetch).toHaveBeenCalledTimes(1);
	});
});

describe('signing out', () => {
	it('ends the session with its refresh token', async () => {
		appFetch.mockResolvedValueOnce(reply({}));
		await audiobookshelf.logout({ ...base, token: 'a', refreshToken: 'r' });
		expect(sent().url).toBe('https://abs.test/logout');
		expect(sent().headers['x-refresh-token']).toBe('r');
		expect(sent().headers.Authorization).toBe('Bearer a');
	});

	it('a legacy token goes alone', async () => {
		appFetch.mockResolvedValueOnce(reply({}));
		await audiobookshelf.logout({ ...base, token: 'legacy' });
		expect(sent().headers['x-refresh-token']).toBeUndefined();
	});
});

it('streams from Jellyfin 12 too, by another link than releases up to 0.2.11: Chrome may still keep their answer', () => {
	expect(jellyfin.mediaUrl({ ...base, token: 'key' }, 'dune')).toBe(
		'https://abs.test/Items/dune/Download?ApiKey=key'
	);
});
