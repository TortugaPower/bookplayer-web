/**
 * Audiobookshelf's JWT sessions (2.26.0 and later; the only sign-in from
 * 3.0.0), as iOS keeps them (AudiobookShelfSessions.swift):
 *
 * - The access token lasts an hour by default and is refreshed when it has
 *   less than five minutes left, with the refresh token (30 days).
 * - The refresh token rotates on every use; the one replaced works for ten
 *   more minutes only. So one refresh per connection at a time, across tabs
 *   and windows (a Web Lock), and callers in this tab share it.
 * - A refused refresh (401) ends the session: the server shows as expired, to
 *   sign in again. Any other failure (unreachable, a 5xx, no answer in 5 s)
 *   keeps it, for the next request to try.
 * - A connection signed in on a server older than 2.26.0 has no refresh token:
 *   its token never expires.
 */
import { getStore } from '../db';
import { openSecret, sealSecret } from '../auth/session';
import { getConnection, notifyConnections, type Connection } from './connections';
import { ServerHttpError, absRefresh } from './media-servers';

/** Long enough for a stream to start and a lookup to finish on the token (iOS). */
export const REFRESH_MARGIN_MS = 5 * 60_000;

/** When a token expires (epoch ms), read from its JWT payload unchecked. Null: never (a legacy token). */
export function tokenExpiry(token: string): number | null {
	const parts = token.split('.');
	if (parts.length !== 3) return null;
	try {
		const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
		const payload = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as {
			exp?: unknown;
		};
		return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
	} catch {
		return null;
	}
}

/**
 * When each connection last refreshed here. A token just refreshed isn't
 * refreshed ahead of time again for a minute, even if it already looks about to
 * expire (a clock running ahead, a server handing out tokens of a few
 * minutes): that would refresh on every call. The 401 path still covers it.
 */
const refreshedAt = new Map<string, number>();
const REFRESH_AGAIN_AFTER_MS = 60_000;
/**
 * When a refresh ahead of a call last failed (an unreachable server). Not
 * tried again for a while, so a book of many files away from home doesn't
 * wait on it for each one; a 401 still tries, since the server answered.
 */
const failedAt = new Map<string, number>();
const RETRY_FAILED_AFTER_MS = 30_000;

const within = (at: number | undefined, ms: number) => Date.now() - (at ?? 0) < ms;

export function aboutToExpire(token: string, now = Date.now()): boolean {
	const exp = tokenExpiry(token);
	return exp !== null && exp - now < REFRESH_MARGIN_MS;
}

/**
 * The connection's access token, refreshed first when it's about to expire.
 * Null when it can't be read back.
 */
export async function absAccessToken(
	c: Connection,
	headers: Record<string, string>
): Promise<string | null> {
	const token = await openSecret(c.token);
	if (!token || !c.refreshToken || !aboutToExpire(token)) return token;
	// Held off: the stored token, not the one in the caller's copy (a download
	// batch keeps its copy for hours, and a refresh since replaced it).
	if (
		within(refreshedAt.get(c.id), REFRESH_AGAIN_AFTER_MS) ||
		within(failedAt.get(c.id), RETRY_FAILED_AFTER_MS)
	) {
		const now = await getConnection(c.id);
		return (now && (await openSecret(now.token))) ?? token;
	}
	try {
		return (await refreshOnce(c.id, token, headers)) ?? token;
	} catch {
		// Couldn't refresh now: the call goes out with this one, and answers for itself.
		failedAt.set(c.id, Date.now());
		return token;
	}
}

/**
 * After the server refused `rejected` (a 401): a new token, or null when
 * there's no session or it ended. Another caller's refresh since counts.
 * Throws when it couldn't refresh now (unreachable, a 5xx): the session may
 * be fine, so that's not a sign-in to ask for again.
 */
export async function absTokenAfterRejecting(
	id: string,
	rejected: string,
	headers: Record<string, string>
): Promise<string | null> {
	const next = await refreshOnce(id, rejected, headers);
	return next && next !== rejected ? next : null;
}

const running = new Map<string, Promise<string | null>>();

function refreshOnce(
	id: string,
	stale: string,
	headers: Record<string, string>
): Promise<string | null> {
	let p = running.get(id);
	if (!p) {
		const run = () => refresh(id, stale, headers);
		const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
		p = (locks ? locks.request(`abs-refresh:${id}`, run) : run()).finally(() => running.delete(id));
		running.set(id, p);
	}
	return p;
}

/** Inside the lock: the token to use now. Throws when the refresh failed but the session stands. */
async function refresh(
	id: string,
	stale: string,
	headers: Record<string, string>
): Promise<string | null> {
	const c = await getConnection(id);
	if (!c?.server) return null;
	const token = await openSecret(c.token);
	// Refreshed by another tab or window meanwhile.
	if (token && token !== stale && !aboutToExpire(token)) return token;
	const refreshToken = c.refreshToken ? await openSecret(c.refreshToken) : null;
	if (!refreshToken) return token;
	let next: { accessToken: string; refreshToken: string | null };
	try {
		next = await absRefresh({ url: c.server.url, headers }, refreshToken);
	} catch (err) {
		if (err instanceof ServerHttpError && err.status === 401) {
			await endSession(id, refreshToken);
			return null;
		}
		console.warn('Could not refresh the Audiobookshelf session', err);
		throw err;
	}
	// Removed or signed in again meanwhile: what came back isn't its session now.
	const now = await getConnection(id);
	if (!now?.refreshToken || (await openSecret(now.refreshToken)) !== refreshToken)
		return now ? openSecret(now.token) : null;
	await (
		await getStore()
	).put('connections', {
		...now,
		token: await sealSecret(next.accessToken),
		refreshToken: await sealSecret(next.refreshToken ?? refreshToken)
	} satisfies Connection);
	refreshedAt.set(id, Date.now());
	failedAt.delete(id);
	notifyConnections();
	return next.accessToken;
}

/** The server ended the session: forget it, and show the server as expired. */
async function endSession(id: string, refreshToken: string): Promise<void> {
	const c = await getConnection(id);
	if (!c?.server || !c.refreshToken || (await openSecret(c.refreshToken)) !== refreshToken) return;
	await (
		await getStore()
	).put('connections', { ...c, refreshToken: null, server: { ...c.server, expired: true } });
	notifyConnections();
}
