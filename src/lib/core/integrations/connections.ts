/**
 * Connections to other services: any number of Hardcover accounts now, media
 * servers later. They live on this device only (Android keeps them per device
 * too) and survive sign-out. Tokens are sealed at rest.
 */
import { getStore } from '../db';
import { uuid } from '../id';
import { openSecret, sealSecret } from '../auth/session';

export type ConnectionKind = 'hardcover' | 'jellyfin' | 'audiobookshelf';

export interface HardcoverOptions {
	/** Match newly imported books on Hardcover. Android default: off. */
	autoMatch: boolean;
	/** Put linked books on Want to Read. Android default: on. */
	autoAddWantToRead: boolean;
	/** 0..1 progress before a book becomes Currently Reading. Android default: 1%. */
	readingThreshold: number;
}

export const DEFAULT_HARDCOVER_OPTIONS: HardcoverOptions = {
	autoMatch: false,
	autoAddWantToRead: true,
	readingThreshold: 0.01
};

export interface Connection {
	id: string;
	kind: ConnectionKind;
	/** What the list shows: the account's username, or what the user typed. */
	name: string;
	/** Account id on the service, to spot the same account added twice. */
	accountId: string | null;
	/** Sealed with `sealSecret`. */
	token: string;
	/**
	 * Audiobookshelf's refresh token (2.26.0+), sealed like `token`. Renews
	 * `token`, which then lasts an hour (abs-session.ts). Kept on this device
	 * only: never sent to the account.
	 */
	refreshToken?: string | null;
	createdAt: number;
	hardcover?: HardcoverOptions;
	/** Jellyfin and Audiobookshelf only. */
	server?: ServerInfo;
}

export interface ServerInfo {
	/** Base URL with a trailing slash. */
	url: string;
	username: string | null;
	/** Server-reported id (Jellyfin System/Info Id, Audiobookshelf serverSettings.id). */
	stableId: string | null;
	selectedLibraryId: string | null;
	/** Custom request headers as JSON, sealed like the token. Null when none. */
	headers: string | null;
	/** Set when the server refused the token; cleared by signing in again. */
	expired?: boolean;
}

type Listener = () => void;
const listeners = new Set<Listener>();
export function onConnectionsChange(l: Listener): () => void {
	listeners.add(l);
	return () => listeners.delete(l);
}
export function notifyConnections() {
	notify();
}
function notify() {
	for (const l of listeners) l();
}

export async function listConnections(kind?: ConnectionKind): Promise<Connection[]> {
	const store = await getStore();
	const rows = kind
		? await store.getByIndex<Connection>('connections', 'kind', kind)
		: await store.getAll<Connection>('connections');
	return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export async function getConnection(id: string): Promise<Connection | undefined> {
	return (await getStore()).get<Connection>('connections', id);
}

/** The usable token, or null when it cannot be read back (e.g. browser data was reset). */
export async function connectionToken(c: Connection): Promise<string | null> {
	return openSecret(c.token);
}

/**
 * Add or update a connection. A new token replaces the stored one; leaving it
 * undefined keeps it. Adding an account that is already connected updates it.
 */
export async function saveConnection(input: {
	id?: string;
	kind: ConnectionKind;
	name: string;
	accountId: string | null;
	token?: string;
	hardcover?: HardcoverOptions;
}): Promise<Connection> {
	const store = await getStore();
	const existing =
		(input.id ? await getConnection(input.id) : undefined) ??
		(input.accountId
			? (await listConnections(input.kind)).find((c) => c.accountId === input.accountId)
			: undefined);
	if (!existing && input.token === undefined) throw new Error('A new connection needs a token');
	const row: Connection = {
		id: existing?.id ?? uuid(),
		kind: input.kind,
		name: input.name,
		accountId: input.accountId ?? existing?.accountId ?? null,
		token: input.token !== undefined ? await sealSecret(input.token.trim()) : existing!.token,
		createdAt: existing?.createdAt ?? Date.now(),
		hardcover: input.hardcover ?? existing?.hardcover,
		server: existing?.server
	};
	await store.put('connections', row);
	notify();
	return row;
}

export async function removeConnection(id: string): Promise<void> {
	const store = await getStore();
	await store.delete('connections', id);
	// Forget what was already sent from this account.
	for (const row of await store.getAll<{ key: string }>('kv'))
		if (row.key.startsWith(`hardcover_mark:${id}:`)) await store.delete('kv', row.key);
	notify();
}

/** Hardcover accounts with a readable token. */
export async function hardcoverAccounts(): Promise<
	{ connection: Connection; token: string; options: HardcoverOptions }[]
> {
	const out = [];
	for (const c of await listConnections('hardcover')) {
		const token = await connectionToken(c);
		if (!token) continue;
		out.push({ connection: c, token, options: { ...DEFAULT_HARDCOVER_OPTIONS, ...c.hardcover } });
	}
	return out;
}
