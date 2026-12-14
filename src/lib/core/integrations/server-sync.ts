/**
 * Media servers saved on the BookPlayer account (/v1/user/integrations), so a
 * new device can connect to a streamed book's server with only its password.
 *
 * - Connecting, signing in again or removing a server queues one task per
 *   `hostId`. The task carries only the id. When it runs, it sends what this
 *   device has under that id then: the server's details (PUT), or a DELETE
 *   when none is left. Custom headers can hold secrets, so they stay sealed
 *   in the connection and never sit in the queue in the clear. Several
 *   accounts on one server share its `hostId`, and removing one keeps the
 *   server saved for the others.
 * - The password or token is never sent. Custom headers are: the API stores
 *   them with the server, so another device connects with only the password.
 * - Removing the last connection here for a `hostId` deletes the account copy
 *   for every device, as the API contract has it (remove → DELETE).
 * - A body the API refuses (422) is dropped, as is a 404 from an API that
 *   doesn't have the route yet. A 5xx or a network failure retries. Nothing
 *   here ever removes a server from this device.
 */
import { ApiError } from '../api/client';
import { integrationsApi, type SavedServer, type SavedServerInput } from '../api/integrations';
import { loadAccount } from '../auth/session';
import { can } from '../auth/tier';
import { enqueue } from '../sync/outbox';
import type { SyncTask } from '../types';
import { canonicalServerKey } from './address';
import type { Connection } from './connections';
import { hostIdFor, listServers, serverHeaders } from './servers';

async function syncedAccount(): Promise<string | null> {
	const account = await loadAccount();
	return account && can.cloudSync(account.tier) ? account.id : null;
}

/** Queue sending this server's current state to the account. Needs Lite or Pro. */
export async function queueServerSync(hostId: string): Promise<void> {
	if (!hostId || !(await syncedAccount())) return;
	// Removed here: stop offering it as saved before the DELETE has run.
	if (!(await localServer(hostId))) forget(hostId);
	await enqueue('sync_integration', { hostId }, `integration:${hostId}`);
}

/** The server this device has under `hostId`: the newest account added, when several. */
async function localServer(hostId: string): Promise<Connection | null> {
	return (await listServers()).filter((c) => hostIdFor(c) === hostId).at(-1) ?? null;
}

async function toInput(c: Connection, hostId: string): Promise<SavedServerInput> {
	return {
		hostId,
		providerName: c.kind,
		// The port, when not the default, is already part of the saved URL.
		url: c.server!.url,
		port: null,
		username: c.server!.username || null,
		headers: await serverHeaders(c)
	};
}

export async function runIntegrationTask(task: SyncTask): Promise<void> {
	const hostId = String(task.payload.hostId ?? '');
	if (!hostId) return;
	try {
		const local = await localServer(hostId);
		if (local) {
			const saved = await integrationsApi.put(await toInput(local, hostId));
			if (saved) remember(saved);
		} else {
			await integrationsApi.remove(hostId);
			forget(hostId);
		}
	} catch (err) {
		if (err instanceof ApiError && err.status === 422) {
			// Never succeeds as sent: retrying would only hold the queue.
			console.warn(`The account refused the saved server ${hostId}: ${err.message}`);
			return;
		}
		// The API doesn't have saved servers yet: nothing to sync.
		if (err instanceof ApiError && err.status === 404) return;
		throw err;
	}
}

// ---------- restoring on another device ----------

/** The account's saved servers, as last fetched, and whose account they are. */
let cache: { accountId: string; list: SavedServer[] } | null = null;
let fetching: Promise<SavedServer[]> | null = null;

function remember(s: SavedServer) {
	if (!cache) return;
	const id = s.hostId.toLowerCase();
	cache.list = [...cache.list.filter((x) => x.hostId.toLowerCase() !== id), s];
}

function forget(hostId: string) {
	const id = hostId.toLowerCase();
	if (cache) cache.list = cache.list.filter((x) => x.hostId.toLowerCase() !== id);
}

/**
 * Fetch the account's saved servers into the cache. Throws when the fetch
 * fails, so a failure is never taken for "none saved". A 404 (an API without
 * the feature) is "none saved".
 */
async function fetchSaved(accountId: string): Promise<SavedServer[]> {
	fetching ??= integrationsApi
		.list()
		.catch((err) => {
			if (err instanceof ApiError && err.status === 404) return [] as SavedServer[];
			throw err;
		})
		.then((list) => {
			cache = { accountId, list };
			return list;
		})
		.finally(() => (fetching = null));
	return fetching;
}

/** After sign-in: have the saved servers at hand for the first streamed book. */
export async function prefetchSavedServers(): Promise<void> {
	const accountId = await syncedAccount();
	if (!accountId) return;
	await fetchSaved(accountId).catch((err) =>
		console.warn('Could not fetch the saved media servers', err)
	);
}

/**
 * The saved server with this `hostId`, to fill in the connect form: from the
 * cache, else fetched again (another device may have saved it since). Null
 * when there is none, or when it can't be fetched now: the form then starts
 * empty, as without saved servers.
 */
export async function savedServerFor(
	hostId: string,
	providerName: string
): Promise<SavedServer | null> {
	const accountId = await syncedAccount();
	if (!accountId || !hostId) return null;
	const host = hostId.toLowerCase();
	const find = (list: SavedServer[]) =>
		list.find((s) => s.hostId.toLowerCase() === host && s.providerName === providerName) ?? null;
	if (cache?.accountId === accountId) {
		const hit = find(cache.list);
		if (hit) return hit;
	}
	try {
		return find(await fetchSaved(accountId));
	} catch (err) {
		console.warn('Could not fetch the saved media servers', err);
		return null;
	}
}

/**
 * The account's saved servers that have no server on this device, to offer
 * signing in to them with only the password. `fresh` fetches again (another
 * device may have saved one since); a failed fetch falls back to the last
 * list, never to "none saved".
 */
export async function savedServersNotHere(fresh = false): Promise<SavedServer[]> {
	const accountId = await syncedAccount();
	if (!accountId) return [];
	let list = cache?.accountId === accountId ? cache.list : null;
	if (fresh || !list) {
		try {
			list = await fetchSaved(accountId);
		} catch (err) {
			console.warn('Could not fetch the saved media servers', err);
		}
	}
	if (!list) return [];
	// Here under its hostId, or at its address (another device may have saved
	// it under another id, as serverForResource also matches).
	const local = await listServers();
	const ids = new Set(local.map((c) => hostIdFor(c).toLowerCase()));
	const urls = new Set(local.map((c) => `${c.kind} ${canonicalServerKey(c.server!.url)}`));
	return list.filter(
		(s) =>
			(s.providerName === 'jellyfin' || s.providerName === 'audiobookshelf') &&
			!ids.has(s.hostId.toLowerCase()) &&
			!urls.has(`${s.providerName} ${canonicalServerKey(s.url)}`)
	);
}

/** Tests only. */
export function resetSavedServersCache(): void {
	cache = null;
	fetching = null;
}
