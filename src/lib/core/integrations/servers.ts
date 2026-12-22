/**
 * Saved Jellyfin and Audiobookshelf servers. Any number of each, even several
 * accounts on one server. Rules from Android (ExternalServerUpsert.kt,
 * ExternalServiceUtils.serverForResource):
 *
 * - Adding the same server and account again replaces that row, keeping its
 *   id and chosen library.
 * - A link's `hostId` is the server's stable id, else its canonical URL, so
 *   any device with that server can play a streamed book.
 * - Removing a server leaves its streamed books; they play again once a
 *   matching server is added.
 */
import { getStore } from '../db';
import { uuid } from '../id';
import { openSecret, sealSecret } from '../auth/session';
import type { ExternalResource } from '../types';
import { canonicalServerKey } from './address';
import { aboutToExpire, absAccessToken, absTokenAfterRejecting } from './abs-session';
import {
	connectionToken,
	listConnections,
	getConnection,
	notifyConnections,
	type Connection
} from './connections';
import {
	SessionExpiredError,
	UnreachableError,
	absRefresh,
	clientFor,
	type ServerAuth,
	type ServerKind,
	type ServerLogin
} from './media-servers';

export const SERVER_KINDS: ServerKind[] = ['jellyfin', 'audiobookshelf'];

export function isServerKind(kind: string): kind is ServerKind {
	return (SERVER_KINDS as string[]).includes(kind);
}

export async function listServers(kind?: ServerKind): Promise<Connection[]> {
	const all = kind ? await listConnections(kind) : await listConnections();
	return all.filter((c) => isServerKind(c.kind) && c.server);
}

export function hostIdFor(c: Connection): string {
	return c.server?.stableId || canonicalServerKey(c.server?.url ?? '');
}

export async function serverHeaders(c: Connection): Promise<Record<string, string>> {
	if (!c.server?.headers) return {};
	const plain = await openSecret(c.server.headers);
	try {
		return plain ? (JSON.parse(plain) as Record<string, string>) : {};
	} catch {
		return {};
	}
}

/**
 * URL, token and headers for calls to this server, asked for right before
 * they're made: an Audiobookshelf token is refreshed first when about to
 * expire, and again after a 401. Null token when it can't be read back.
 */
export async function serverAuth(c: Connection): Promise<ServerAuth> {
	const headers = await serverHeaders(c);
	if (c.kind !== 'audiobookshelf' || !c.refreshToken)
		return { url: c.server?.url ?? '', token: await connectionToken(c), headers };
	return {
		url: c.server?.url ?? '',
		token: await absAccessToken(c, headers),
		headers,
		renew: (rejected) => absTokenAfterRejecting(c.id, rejected, headers)
	};
}

/**
 * Sign out of a server whose row is already removed or replaced, from its
 * tokens as they were: in the background, so a server that's gone or offline
 * never holds up the change here. An Audiobookshelf token about to expire is
 * refreshed first, for a logout it accepts; its refresh token ends the session.
 */
function endServerSession(c: Connection): void {
	if (!isServerKind(c.kind)) return;
	const kind = c.kind;
	void (async () => {
		const url = c.server?.url ?? '';
		const headers = await serverHeaders(c);
		let token = await connectionToken(c);
		let refreshToken = c.refreshToken ? await openSecret(c.refreshToken) : null;
		if (refreshToken && token && aboutToExpire(token)) {
			try {
				const next = await absRefresh({ url, headers }, refreshToken);
				token = next.accessToken;
				refreshToken = next.refreshToken ?? refreshToken;
			} catch {
				/* sign out with what there is */
			}
		}
		await clientFor(kind).logout({ url, token, headers, refreshToken });
	})().catch(() => undefined);
}

/** The saved server a streamed book points at: stable id first, then the canonical URL. */
export async function serverForResource(r: ExternalResource): Promise<Connection | null> {
	if (!r.hostId || !isServerKind(r.providerName)) return null;
	const candidates = await listServers(r.providerName);
	const host = r.hostId.toLowerCase();
	return (
		candidates.find((c) => c.server?.stableId?.toLowerCase() === host) ??
		candidates.find((c) => canonicalServerKey(c.server!.url) === r.hostId) ??
		null
	);
}

/**
 * Save a signed-in server. Replaces the row for the same server and account
 * (or `replacingId` when signing in again), keeping its id and library.
 */
export async function saveServer(input: {
	kind: ServerKind;
	url: string;
	name: string;
	login: ServerLogin;
	probeStableId: string | null;
	headers: Record<string, string>;
	replacingId?: string;
}): Promise<Connection> {
	const store = await getStore();
	const key = canonicalServerKey(input.url);
	const sameAccount = (c: Connection) =>
		c.accountId && input.login.userId
			? c.accountId === input.login.userId
			: (c.server?.username ?? '') === input.login.username;
	const servers = await listServers(input.kind);
	let existing = servers.find((c) => canonicalServerKey(c.server!.url) === key && sameAccount(c));
	if (!existing && input.replacingId) {
		const r = await getConnection(input.replacingId);
		if (r && sameAccount(r)) existing = r;
	}
	const headers = Object.keys(input.headers).length
		? await sealSecret(JSON.stringify(input.headers))
		: null;
	const row: Connection = {
		id: existing?.id ?? uuid(),
		kind: input.kind,
		name: input.name,
		accountId: input.login.userId,
		token: await sealSecret(input.login.token),
		refreshToken: input.login.refreshToken ? await sealSecret(input.login.refreshToken) : null,
		createdAt: existing?.createdAt ?? Date.now(),
		server: {
			url: input.url,
			username: input.login.username || null,
			stableId: input.login.stableId ?? input.probeStableId ?? existing?.server?.stableId ?? null,
			selectedLibraryId: existing?.server?.selectedLibraryId ?? null,
			headers,
			expired: false
		}
	};
	// Audiobookshelf tokens are revoked when replaced, with their session; Jellyfin's are not (Android).
	if (existing && input.kind === 'audiobookshelf') {
		const old = await connectionToken(existing);
		if (old && old !== input.login.token) endServerSession(existing);
	}
	await store.put('connections', row);
	notifyConnections();
	return row;
}

export async function updateServer(
	id: string,
	patch: Partial<Pick<Connection, 'name'>> & { server?: Partial<NonNullable<Connection['server']>> }
): Promise<void> {
	const c = await getConnection(id);
	if (!c?.server) return;
	const next: Connection = {
		...c,
		...(patch.name !== undefined ? { name: patch.name } : {}),
		server: { ...c.server, ...patch.server }
	};
	await (await getStore()).put('connections', next);
	notifyConnections();
}

export async function markExpired(id: string): Promise<void> {
	const c = await getConnection(id);
	if (c?.server && !c.server.expired) await updateServer(id, { server: { expired: true } });
}

/** Remove a server and revoke its token and session. Streamed books stay. */
export async function removeServer(id: string): Promise<void> {
	const c = await getConnection(id);
	if (!c) return;
	await (await getStore()).delete('connections', id);
	notifyConnections();
	endServerSession(c);
}

export type ServerHealth =
	| { state: 'online' }
	| { state: 'unreachable'; detail: string }
	| { state: 'expired' }
	| { state: 'error'; detail: string };

/**
 * Is the server up, and does it still accept our sign-in? Lists its libraries:
 * a real signed-in call, so a refused token shows as expired, not online.
 * Keeps the saved `expired` flag in step with the answer.
 */
export async function checkServer(c: Connection): Promise<ServerHealth> {
	if (!isServerKind(c.kind) || !c.server) return { state: 'error', detail: 'Not a media server' };
	const auth = await serverAuth(c);
	if (!auth.token) {
		await markExpired(c.id);
		return { state: 'expired' };
	}
	try {
		await clientFor(c.kind).libraries(auth);
		if (c.server.expired) await updateServer(c.id, { server: { expired: false } });
		return { state: 'online' };
	} catch (err) {
		// A 403 is this user's permissions: signing in again won't help.
		if (err instanceof SessionExpiredError && err.status === 403)
			return { state: 'error', detail: 'HTTP 403' };
		if (err instanceof SessionExpiredError) {
			await markExpired(c.id);
			return { state: 'expired' };
		}
		if (err instanceof UnreachableError) return { state: 'unreachable', detail: err.detail };
		return { state: 'error', detail: err instanceof Error ? err.message : String(err) };
	}
}
