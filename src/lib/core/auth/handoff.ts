/**
 * Desktop sign-in through the system browser.
 *
 * The desktop app opens the hosted login page with `?desktop=1&state=<nonce>`.
 * After signing in there, the page hands the session back through
 * `bookplayer://auth?...`. The app accepts it only when `state` matches the
 * nonce it generated, so a link crafted by someone else is ignored.
 *
 * The link currently carries the API token. Once the backend offers a
 * one-time code exchange, `buildHandoffUrl` sends a code instead and
 * `redeemHandoff` swaps it for the token; nothing else changes.
 */
import type { Account } from '../types';

export const HANDOFF_SCHEME = 'bookplayer';
export const HANDOFF_HOST = 'auth';
const STATE_KEY = 'bookplayer.handoff.state';
const NEXT_KEY = 'bookplayer.handoff.next';

export interface HandoffPayload {
	state: string;
	token: string;
	id: string;
	email: string;
	revenuecatId: string | null;
}

/** Web side: the link that returns a signed-in session to the desktop app. */
export function buildHandoffUrl(account: Account, token: string, state: string): string {
	const q = new URLSearchParams({ state, token, id: account.id, email: account.email });
	if (account.revenuecatId) q.set('rc', account.revenuecatId);
	return `${HANDOFF_SCHEME}://${HANDOFF_HOST}?${q.toString()}`;
}

/** Parse a `bookplayer://auth?...` link. Returns null for anything else. */
export function parseHandoffUrl(raw: string): HandoffPayload | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.protocol !== `${HANDOFF_SCHEME}:`) return null;
	// `bookplayer://auth?x` parses with host "auth"; some platforms deliver `bookplayer:auth?x`.
	const target = url.host || url.pathname.replace(/^\/+/, '');
	if (target !== HANDOFF_HOST) return null;
	const p = url.searchParams;
	const state = p.get('state');
	const token = p.get('token');
	const id = p.get('id');
	const email = p.get('email');
	if (!state || !token || !id || !email) return null;
	return { state, token, id, email, revenuecatId: p.get('rc') };
}

/**
 * Desktop side: create and remember the nonce for one sign-in attempt, and
 * the same-origin path to open once it succeeds.
 */
export function newHandoffState(next: string | null = null): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	const state = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
	sessionStorage.setItem(STATE_KEY, state);
	if (next) sessionStorage.setItem(NEXT_KEY, next);
	else sessionStorage.removeItem(NEXT_KEY);
	return state;
}

/** Desktop side: where the sign-in that just finished was headed, once. */
export function takeHandoffNext(): string | null {
	const next = sessionStorage.getItem(NEXT_KEY);
	sessionStorage.removeItem(NEXT_KEY);
	return next;
}

/** Desktop side: true once for the nonce this app issued; the nonce is then spent. */
export function consumeHandoffState(state: string): boolean {
	const expected = sessionStorage.getItem(STATE_KEY);
	if (!expected || expected !== state) return false;
	sessionStorage.removeItem(STATE_KEY);
	return true;
}

/** On the web account page: add a passkey for this account id, asked by the desktop app. */
export const ADD_PASSKEY_PARAM = 'add-passkey';

/**
 * Where the desktop app sends someone to add a passkey: the web account page,
 * through the login page so a browser that isn't signed in signs in first.
 * The desktop app can't create one itself: a passkey belongs to the web app's
 * origin, which only the browser can use.
 */
export function webAddPasskeyUrl(webAppUrl: string, accountId: string): string {
	const base = webAppUrl.replace(/\/+$/, '');
	const next = `/account?${ADD_PASSKEY_PARAM}=${encodeURIComponent(accountId)}`;
	return `${base}/login?next=${encodeURIComponent(next)}`;
}

/** The hosted login page the desktop app opens in the browser. */
export function webLoginUrl(webAppUrl: string, state: string): string {
	const base = webAppUrl.replace(/\/+$/, '');
	return `${base}/login?desktop=1&state=${encodeURIComponent(state)}`;
}
