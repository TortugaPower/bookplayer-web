import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	buildHandoffUrl,
	consumeHandoffState,
	newHandoffState,
	takeHandoffNext,
	parseHandoffUrl,
	webAddPasskeyUrl,
	webLoginUrl
} from './handoff';
import { Tier } from '../types';

const store = new Map<string, string>();
beforeEach(() => {
	store.clear();
	vi.stubGlobal('sessionStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v),
		removeItem: (k: string) => void store.delete(k)
	});
});

const account = { id: 'apple-sub', email: 'a@b.com', tier: Tier.PRO, revenuecatId: 'rc-1' };

describe('desktop handoff', () => {
	it('round-trips a session through the link', () => {
		const url = buildHandoffUrl(account, 'tok/with+chars', 'abc');
		expect(url.startsWith('bookplayer://auth?')).toBe(true);
		expect(parseHandoffUrl(url)).toEqual({
			state: 'abc',
			token: 'tok/with+chars',
			id: 'apple-sub',
			email: 'a@b.com',
			revenuecatId: 'rc-1'
		});
	});

	it('rejects other schemes, other targets and incomplete links', () => {
		expect(parseHandoffUrl('https://auth?state=a&token=b&id=c&email=d')).toBeNull();
		expect(parseHandoffUrl('bookplayer://library?state=a&token=b&id=c&email=d')).toBeNull();
		expect(parseHandoffUrl('bookplayer://auth?state=a&token=b')).toBeNull();
		expect(parseHandoffUrl('not a url')).toBeNull();
	});

	it('accepts only the nonce it issued, and only once', () => {
		const state = newHandoffState();
		expect(state).toMatch(/^[0-9a-f]{32}$/);
		expect(consumeHandoffState('someone-else')).toBe(false);
		expect(consumeHandoffState(state)).toBe(true);
		expect(consumeHandoffState(state)).toBe(false);
	});

	it('remembers where the sign-in was headed, once, and forgets it for the next attempt', () => {
		newHandoffState('/library?upgrade=pro');
		expect(takeHandoffNext()).toBe('/library?upgrade=pro');
		expect(takeHandoffNext()).toBeNull();
		newHandoffState('/account');
		newHandoffState();
		expect(takeHandoffNext()).toBeNull();
	});

	it('builds the hosted login URL', () => {
		expect(webLoginUrl('https://host.ts.net/', 'x y')).toBe(
			'https://host.ts.net/login?desktop=1&state=x%20y'
		);
	});

	it('sends a passkey request through the login page to the account page', () => {
		const url = new URL(webAddPasskeyUrl('https://host.ts.net/', 'acct 1'));
		expect(url.pathname).toBe('/login');
		expect(url.searchParams.get('next')).toBe('/account?add-passkey=acct%201');
		expect(url.searchParams.has('desktop')).toBe(false);
	});
});
