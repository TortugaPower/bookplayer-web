/**
 * Audiobookshelf's JWT sessions (2.26.0 and later; the only sign-in from
 * 3.0.0), by the phones' rules (iOS: AudiobookShelfSessions.swift):
 *
 * - The access token lasts an hour by default and is refreshed when it has
 *   less than five minutes left, with the refresh token (30 days; 7 before
 *   2.31.0).
 * - The refresh token is replaced on every use, and a spent one soon stops
 *   working (at once before 2.35.0). So one refresh per connection at a time,
 *   across tabs and windows (a Web Lock), and one that started always gets to
 *   finish and save: only its callers stop waiting.
 * - A refused refresh (401) ends the session: the server shows as expired, to
 *   sign in again. Any other failure keeps it, for the next request to try.
 * - A connection signed in on a server older than 2.26.0 has no refresh token:
 *   its token never expires.
 */
import { getStore } from '../db';
import { openSecret, sealSecret } from '../auth/session';
import { getConnection, notifyConnections, type Connection } from './connections';
import { ServerHttpError, UnreachableError, absRefresh } from './media-servers';

/** Long enough for a stream to start and a lookup to finish on the token (iOS). */
export const REFRESH_MARGIN_MS = 5 * 60_000;

/** When a token was issued and when it expires (epoch ms), read unchecked. Null: a legacy token, which never does. */
export function tokenTimes(token: string): { issued: number; expires: number } | null {
	const parts = token.split('.');
	if (parts.length !== 3) return null;
	try {
		const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
		const { iat, exp } = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as {
			iat?: unknown;
			exp?: unknown;
		};
		if (typeof exp !== 'number') return null;
		return { issued: typeof iat === 'number' ? iat * 1000 : 0, expires: exp * 1000 };
	} catch {
		return null;
	}
}

const timeLeft = (token: string) => (tokenTimes(token)?.expires ?? Infinity) - Date.now();

/** Whether a stream link stops working soon: an Audiobookshelf one carries its token. */
export function streamLinkEnds(link: string): boolean {
	const token = /[?&]token=([^&]+)/.exec(link)?.[1];
	return !!token && timeLeft(token) < REFRESH_MARGIN_MS;
}

/**
 * The connection's access token, refreshed first when it's about to expire.
 * Null when it can't be read back or the server ended the session. Throws when
 * it has expired and couldn't be refreshed now, or not `within` that many ms.
 */
export async function absAccessToken(
	c: Connection,
	headers: Record<string, string>,
	within?: number
): Promise<string | null> {
	// The stored row, not the caller's copy: a download batch keeps its copy for
	// hours, and a refresh has replaced its token since.
	const row = (await getConnection(c.id)) ?? c;
	const token = await openSecret(row.token);
	if (!token || !row.refreshToken || timeLeft(token) >= REFRESH_MARGIN_MS) return token;
	try {
		return await wait(c, refreshOnce(c.id, token, headers), within);
	} catch (err) {
		// Refreshed ahead of time, the one in hand is still good.
		if (timeLeft(token) > 0) return token;
		throw err;
	}
}

/**
 * After the server refused `rejected` (a 401): a new token, or null when
 * there's no session or it ended. Another caller's refresh since counts.
 * Throws `UnreachableError` when it couldn't refresh now (a 5xx too): the
 * session may be fine, so that's not a sign-in to ask for again.
 */
export async function absTokenAfterRejecting(
	c: Connection,
	rejected: string,
	headers: Record<string, string>,
	within?: number
): Promise<string | null> {
	const next = await wait(c, refreshOnce(c.id, rejected, headers), within);
	return next === rejected ? null : next;
}

/** A caller that stops waiting leaves the refresh running, for the next one. */
function wait<T>(c: Connection, refreshing: Promise<T>, within?: number): Promise<T> {
	if (within === undefined) return refreshing;
	let timer: ReturnType<typeof setTimeout>;
	const tooLong = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new UnreachableError(c.server?.url ?? '')), within);
	});
	return Promise.race([refreshing, tooLong]).finally(() => clearTimeout(timer));
}

const running = new Map<string, Promise<string | null>>();

/** A new token in place of `stale`, for as long as that takes. */
export function refreshOnce(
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
	if (token && token !== stale && timeLeft(token) >= REFRESH_MARGIN_MS) return token;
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
		// One kind of failure, to try again later (iOS): a proxy's 403 here would read as
		// the server refusing the book, and a place waiting to be sent would be dropped.
		throw new UnreachableError(c.server.url, err instanceof Error ? err.message : String(err));
	}
	const sealed = {
		token: await sealSecret(next.accessToken),
		refreshToken: await sealSecret(next.refreshToken ?? refreshToken)
	};
	// Removed or signed in again meanwhile: what came back isn't its session now.
	const now = await getConnection(id);
	if (!now?.refreshToken || (await openSecret(now.refreshToken)) !== refreshToken)
		return now ? openSecret(now.token) : null;
	await (await getStore()).put('connections', { ...now, ...sealed } satisfies Connection);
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
