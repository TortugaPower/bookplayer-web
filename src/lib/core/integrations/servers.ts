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
	const read = async () =>
		(kind ? await listConnections(kind) : await listConnections()).filter(
			(c) => isServerKind(c.kind) && c.server
		);
	const servers = await read();
	if (!servers.some((c) => !c.server!.uuid)) return servers;
	// One migration at a time: readers at the same moment share its uuids.
	migrating ??= giveUuids().finally(() => (migrating = null));
	await migrating;
	return read();
}

let migrating: Promise<void> | null = null;

const hostKey = (c: Connection) => `${c.kind}|${hostIdFor(c).toLowerCase()}`;

/**
 * Once, for rows saved before uuids: one per host, shared by every account
 * on it, saved right away so it never changes.
 */
async function giveUuids(): Promise<void> {
	const servers = (await listConnections()).filter((c) => isServerKind(c.kind) && c.server);
	const missing = servers.filter((c) => !c.server!.uuid);
	if (!missing.length) return;
	const byHost = new Map<string, string>();
	for (const c of servers) if (c.server!.uuid) byHost.set(hostKey(c), c.server!.uuid);
	const store = await getStore();
	for (const c of missing) {
		const id = byHost.get(hostKey(c)) ?? uuid().toLowerCase();
		byHost.set(hostKey(c), id);
		c.server = { ...c.server!, uuid: id };
		await store.put('connections', c);
	}
}

/**
 * Give every connection under this host the account's uuid for it. Nothing is
 * sent: the account already has it.
 */
export async function setServerUuid(kind: string, hostId: string, id: string): Promise<void> {
	const host = hostId.toLowerCase();
	const store = await getStore();
	for (const c of await listServers())
		if (c.kind === kind && hostIdFor(c).toLowerCase() === host && c.server!.uuid !== id)
			await store.put('connections', { ...c, server: { ...c.server!, uuid: id } });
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
function syncToAccount(c: Connection) {
	void import('./server-sync')
		.then((s) => s.queueServerSync(hostIdFor(c), c.kind))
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
	/** The account's entry this sign-in started from: its uuid, when the hostId matches. */
	restored?: { uuid: string | null; hostId: string } | null;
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
			// The server's own id, so every device (and the account) names it the
			// same: a server restored from the account needs no id of its own.
			stableId:
				input.kind === 'audiobookshelf'
					? null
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
	row.server!.uuid = serverUuid(row, existing, servers, input.restored);
	await store.put('connections', row);
	// Restored from the account: every connection under its host takes its uuid (iOS).
	if (row.server!.uuid === input.restored?.uuid?.toLowerCase())
		await setServerUuid(row.kind, hostIdFor(row), row.server!.uuid);
	notifyConnections();
	// Only this hostId: signed in again at another address (an Audiobookshelf
	// server's hostId), the old one stays on the account for devices still
	// using it. Only removing a server deletes its account copy.
	syncToAccount(row);
	return row;
}

/**
 * The saved server's uuid: the account entry's when signing in from it, else
 * the one already used for this host. Signed in again at another hostId, it's
 * another entry on the account, so a new one.
 */
function serverUuid(
	row: Connection,
	existing: Connection | undefined,
	servers: Connection[],
	restored: { uuid: string | null; hostId: string } | null | undefined
): string {
	const key = hostKey(row);
	if (restored?.uuid && `${row.kind}|${restored.hostId.toLowerCase()}` === key)
		return restored.uuid.toLowerCase();
	if (existing?.server?.uuid && hostKey(existing) === key) return existing.server.uuid;
	const sibling = servers.find((c) => c.id !== existing?.id && hostKey(c) === key);
	return sibling?.server?.uuid ?? uuid().toLowerCase();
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
	if (isServerKind(c.kind)) syncToAccount(c);
}

/**
 * Remove a server another device removed from the account. Nothing is sent
 * to the account (it's already gone there), and its token isn't revoked: a
 * mistaken removal only costs the password.
 */
export async function removeServerGoneFromAccount(c: Connection): Promise<void> {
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
