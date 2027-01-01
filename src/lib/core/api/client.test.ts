import { afterEach, describe, expect, it, vi } from 'vitest';
import { version } from '../../../../package.json';

const appFetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
	async () => new Response('{}')
);
vi.mock('$env/static/public', () => ({ PUBLIC_API_BASE_URL: '' }));
vi.mock('../auth/session', () => ({ loadToken: async () => 'token' }));
vi.mock('../net', () => ({ appFetch, resolveApiBase: (base: string) => base }));

afterEach(() => vi.unstubAllGlobals());

describe('a request to our API', () => {
	it.each([
		['web', {}],
		['desktop', { __TAURI_INTERNALS__: {} }]
	])('says which app sent it, and its version: %s', async (app, window) => {
		vi.stubGlobal('window', window);
		vi.resetModules();
		const { http } = await import('./client');
		await http.get('/library');
		expect(Object.fromEntries(appFetch.mock.lastCall![1].headers as Headers)).toEqual({
			accept: 'application/json',
			authorization: 'Bearer token',
			'x-app-version': `${app}/${version}`
		});
	});
});

describe('a signed link', () => {
	const until = Date.parse('2027-01-08T12:00:00Z');

	it.each([
		[
			'CloudFront',
			`https://library.example/Book.m4b?Expires=${until / 1000}&Signature=s&Key-Pair-Id=K`
		],
		['S3', 'https://s3.example/Book.m4b?X-Amz-Date=20270101T120000Z&X-Amz-Expires=604800']
	])('says when it stops working: %s', async (_, link) => {
		const { presignedExpiresAt } = await import('./client');
		expect(presignedExpiresAt(link)).toBe(until);
	});

	it('is fresh until then, less the margin asked for', async () => {
		const { presignedIsFresh } = await import('./client');
		const link = (msLeft: number) =>
			`https://library.example/a.jpg?Expires=${(Date.now() + msLeft) / 1000}`;
		expect(presignedIsFresh(link(-1_000), 0)).toBe(false);
		expect(presignedIsFresh(link(5_000), 0)).toBe(true);
		expect(presignedIsFresh(link(5_000), 10_000)).toBe(false);
	});
});
