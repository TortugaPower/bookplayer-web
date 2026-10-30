import { beforeEach, describe, expect, it, vi } from 'vitest';

let answer: () => Promise<Response>;
vi.mock('../net', () => ({ appFetch: () => answer() }));

const { contributors } = await import('./github');

const json = (body: unknown, status = 200) =>
	Promise.resolve(new Response(JSON.stringify(body), { status }));
const person = (login: string, type = 'User') => ({
	login,
	type,
	avatar_url: `https://avatars/${login}`,
	html_url: `https://github.com/${login}`
});

beforeEach(() => {
	answer = () => json([]);
});

describe('contributors', () => {
	it('keeps people and drops bots', async () => {
		answer = () => json([person('GianniCarlo'), person('dependabot[bot]', 'Bot')]);
		expect(await contributors()).toEqual([
			{
				login: 'GianniCarlo',
				avatarUrl: 'https://avatars/GianniCarlo',
				url: 'https://github.com/GianniCarlo'
			}
		]);
	});

	it('drops rows missing a login, avatar or profile link', async () => {
		const noAvatar = { ...person('b'), avatar_url: undefined };
		const noLink = { ...person('c'), html_url: undefined };
		const noLogin = { ...person('d'), login: undefined };
		answer = () => json([person('a'), noAvatar, noLink, noLogin]);
		expect((await contributors()).map((c) => c.login)).toEqual(['a']);
	});

	it('is empty when GitHub answers an error', async () => {
		answer = () => json({ message: 'rate limited' }, 403);
		expect(await contributors()).toEqual([]);
	});

	it('is empty when the body is not a list', async () => {
		answer = () => json({ message: 'odd' });
		expect(await contributors()).toEqual([]);
	});

	it('is empty when GitHub cannot be reached', async () => {
		answer = () => Promise.reject(new TypeError('offline'));
		expect(await contributors()).toEqual([]);
	});
});
