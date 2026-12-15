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
 * - Saving or removing one also updates the account's copy, without the
 *   password (server-sync.ts). One removed from the account on another
 *   device is removed here too.
 */
import { getStore } from '../db';
import { uuid } from '../id';
import { openSecret, sealSecret } from '../auth/session';
import type { ExternalResource } from '../types';
import { canonicalServerKey } from './address';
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

/**
 * One definition on every app: Jellyfin's own server id (the same over LAN
 * and Tailscale), Audiobookshelf's cleaned-up address (it has no server id;
 * rows saved before this may carry its constant "server-settings").
 */
export function hostIdFor(c: Connection): string {
	const key = canonicalServerKey(c.server?.url ?? '');
	return c.kind === 'audiobookshelf' ? key : c.server?.stableId || key;
}

/** Send these servers' current state to the account (imported late: server-sync imports this file). */
function syncToAccount(...hostIds: string[]) {
	void import('./server-sync')
		.then(async (s) => {
			for (const h of new Set(hostIds)) await s.queueServerSync(h);
		})
		.catch((err) => console.warn('Could not queue the server for the account', err));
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

/** URL, token and headers for calls to this server. Null token when it can't be read back. */
export async function serverAuth(c: Connection): Promise<ServerAuth> {
	return {
		url: c.server?.url ?? '',
		token: await connectionToken(c),
		headers: await serverHeaders(c)
	};
}

/**
 * What v0.2.11 and earlier wrote as an Audiobookshelf book's hostId: the
 * server-settings object's id, the same on every Audiobookshelf server.
 */
const LEGACY_ABS_HOST_ID = 'server-settings';

/** The saved server a streamed book points at: stable id first, then the canonical URL. */
export async function serverForResource(r: ExternalResource): Promise<Connection | null> {
	if (!r.hostId || !isServerKind(r.providerName)) return null;
	const candidates = await listServers(r.providerName);
	// It names no server: the first one, as those versions matched it.
	if (r.providerName === 'audiobookshelf' && r.hostId === LEGACY_ABS_HOST_ID)
		return candidates[0] ?? null;
	const host = r.hostId.toLowerCase();
	return (
		candidates.find((c) => hostIdFor(c).toLowerCase() === host) ??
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
	/**
	 * Connecting to a server saved on the account: the `hostId` its streamed
	 * books carry. It wins over the id the server reports, so this device
	 * saves the server under the same `hostId` and the account keeps one copy.
	 */
	hostId?: string;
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
		createdAt: existing?.createdAt ?? Date.now(),
		server: {
			url: input.url,
			username: input.login.username || null,
			// A restored `hostId` that is the address itself needs no stable id:
			// hostIdFor falls back to the address.
			stableId:
				input.kind === 'audiobookshelf'
					? null
					: input.hostId
						? input.hostId !== key
							? input.hostId
							: null
						: (input.login.stableId ?? input.probeStableId ?? existing?.server?.stableId ?? null),
			selectedLibraryId: existing?.server?.selectedLibraryId ?? null,
			headers,
			expired: false
		}
	};
	// Audiobookshelf tokens are revoked when replaced; Jellyfin's are not (Android).
	if (existing && input.kind === 'audiobookshelf') {
		const old = await connectionToken(existing);
		if (old && old !== input.login.token)
			void clientFor(input.kind)
				.logout(await serverAuth(existing))
				.catch(() => undefined);
	}
	await store.put('connections', row);
	notifyConnections();
	// A changed address or id moves it to another hostId: the old one is updated too.
	syncToAccount(hostIdFor(row), ...(existing ? [hostIdFor(existing)] : []));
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

/** Remove a server and revoke its token. Streamed books stay. */
export async function removeServer(id: string): Promise<void> {
	const c = await getConnection(id);
	if (!c) return;
	if (isServerKind(c.kind))
		void clientFor(c.kind)
			.logout(await serverAuth(c))
			.catch(() => undefined);
	await (await getStore()).delete('connections', id);
	notifyConnections();
	if (isServerKind(c.kind)) syncToAccount(hostIdFor(c));
}

/**
 * Remove a server another device removed from the account. Nothing is sent
 * to the account (it's already gone there). Audiobookshelf's token is still
 * revoked, as on iOS; Jellyfin's is left, as when replacing one.
 */
export async function removeServerGoneFromAccount(c: Connection): Promise<void> {
	if (c.kind === 'audiobookshelf')
		void clientFor(c.kind)
			.logout(await serverAuth(c))
			.catch(() => undefined);
	await (await getStore()).delete('connections', c.id);
	notifyConnections();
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
		if (err instanceof SessionExpiredError) {
			await markExpired(c.id);
			return { state: 'expired' };
		}
		if (err instanceof UnreachableError) return { state: 'unreachable', detail: err.detail };
		return { state: 'error', detail: err instanceof Error ? err.message : String(err) };
	}
}
