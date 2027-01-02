/**
 * Saved Jellyfin and Audiobookshelf servers. Any number of each, even several
 * accounts on one server. Rules from Android (ExternalServerUpsert.kt,
 * ExternalServiceUtils.candidates):
 *
 * - Adding the same server and account again replaces that row, keeping its
 *   id and chosen library.
 * - A link's `hostId` is the server's stable id, else its canonical URL
 *   (always, for Audiobookshelf), so any device with that server can play a
 *   streamed book.
 * - Removing a server leaves its streamed books; they play again once a
 *   matching server is added.
 */
import { getStore } from '../db';
import { uuid } from '../id';
import { openSecret, sealSecret } from '../auth/session';
import type { ExternalResource } from '../types';
import { canonicalServerKey } from './address';
import { absAccessToken, absTokenAfterRejecting, refreshOnce, tokenTimes } from './abs-session';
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

/** What every Audiobookshelf answers as its id. Servers saved and links made before this carry it. */
const SHARED_ABS_ID = 'server-settings';

/** Audiobookshelf has none of its own. */
const stableIdOf = (c: Connection) =>
	c.kind === 'audiobookshelf' ? null : (c.server?.stableId ?? null);

export function hostIdFor(c: Connection): string {
	return stableIdOf(c) || canonicalServerKey(c.server?.url ?? '');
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
 * expire, and again after a 401. Null token when it can't be read back or its
 * session ended. Throws when an expired one can't be refreshed now, or not
 * `within` that many ms: playback has the cloud copy to go to.
 */
export async function serverAuth(c: Connection, within?: number): Promise<ServerAuth> {
	const headers = await serverHeaders(c);
	if (c.kind !== 'audiobookshelf' || !c.refreshToken)
		return { url: c.server?.url ?? '', token: await connectionToken(c), headers };
	return {
		url: c.server?.url ?? '',
		token: await absAccessToken(c, headers, within),
		headers,
		renew: (rejected) => absTokenAfterRejecting(c, rejected, headers, within)
	};
}

const RENEWAL_INTERVAL_MS = 24 * 60 * 60_000;

/**
 * Refreshes the Audiobookshelf sessions nothing has refreshed for a day, each
 * time the app is opened, as the phones do: a server that's saved but not
 * listened to would otherwise ask for the password once its refresh token
 * expired. Nobody waits for it: a server that's away is tried again next time.
 */
export async function renewUnusedSessions(): Promise<void> {
	for (const c of await listServers('audiobookshelf')) {
		const token = c.refreshToken ? await openSecret(c.token) : null;
		const issued = token ? tokenTimes(token)?.issued : undefined;
		if (!token || issued === undefined || Date.now() - issued < RENEWAL_INTERVAL_MS) continue;
		void refreshOnce(c.id, token, await serverHeaders(c)).catch(() => undefined);
	}
}

/**
 * Sign out of a server whose row is already removed or replaced, from its
 * tokens as they were: in the background, so a server that's gone or offline
 * never holds up the change here. An Audiobookshelf session is ended by its
 * refresh token, whatever the access token's age.
 */
function endServerSession(c: Connection): void {
	if (!isServerKind(c.kind)) return;
	const kind = c.kind;
	void (async () => {
		await clientFor(kind).logout({
			url: c.server?.url ?? '',
			token: await connectionToken(c),
			headers: await serverHeaders(c),
			refreshToken: c.refreshToken ? await openSecret(c.refreshToken) : null
		});
	})().catch(() => undefined);
}

/**
 * The saved servers that may have a linked book, by the phones' rule: its own, by
 * stable id, then by canonical URL. Without that one here, every Audiobookshelf
 * server: its own moved, or the link is from when they all shared an id. Its item
 * ids are random, so only the one that has the book knows it. Never Jellyfin's,
 * made from the files' paths: two servers can share one.
 *
 * `known`: worth waiting for one that's away. Its own server is, and so is any of them
 * for a link with the shared id, most likely made here.
 */
export async function serversForResource(
	r: Pick<ExternalResource, 'providerName' | 'hostId'>
): Promise<{ servers: Connection[]; known: boolean }> {
	if (!isServerKind(r.providerName)) return { servers: [], known: false };
	const saved = await listServers(r.providerName);
	const host = r.hostId?.toLowerCase();
	const own =
		host &&
		(saved.find((c) => stableIdOf(c)?.toLowerCase() === host) ??
			saved.find((c) => canonicalServerKey(c.server!.url) === r.hostId));
	if (own) return { servers: [own], known: true };
	if (r.providerName !== 'audiobookshelf') return { servers: [], known: false };
	// One account per address, the first as above: another one there is somebody else's,
	// and a place sent to it would overwrite theirs.
	const byAddress = new Map<string, Connection>();
	for (const c of saved) if (!byAddress.has(hostIdFor(c))) byAddress.set(hostIdFor(c), c);
	return { servers: [...byAddress.values()], known: host === SHARED_ABS_ID };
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
	try {
		const auth = await serverAuth(c);
		if (!auth.token) throw new SessionExpiredError();
		await clientFor(c.kind).libraries(auth);
		if (c.server.expired) await updateServer(c.id, { server: { expired: false } });
		return { state: 'online' };
	} catch (err) {
		if (err instanceof SessionExpiredError) {
			await markExpired(c.id);
			return { state: 'expired' };
		}
		if (err instanceof UnreachableError) return { state: 'unreachable', detail: err.detail };
		return { state: 'error', detail: err instanceof Error ? err.message : String(err) };
	}
}
