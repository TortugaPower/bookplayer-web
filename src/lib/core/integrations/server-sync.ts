/**
 * Media servers saved on the BookPlayer account (/v1/user/integrations), so a
 * new device can connect to a streamed book's server with only its password.
 *
 * - Connecting, signing in again or removing a server queues one task per
 *   `hostId`. The task carries only the id. When it runs, it sends what this
 *   device has under that id then: the server's details (PUT), or a DELETE
 *   when none is left. Several
 *   accounts on one server share its `hostId`, and removing one keeps the
 *   server saved for the others.
 * - The password or token is never sent, nor custom headers' values: only
 *   their names, so another device asks for the values with the password.
 * - Removing the last connection here for a `hostId` deletes the account copy
 *   for every device, as the API contract has it (remove → DELETE).
 * - The account is the truth, as for the library (iOS): at each root refresh,
 *   once this device's servers were sent and none is waiting to be, a server
 *   here that is no longer on the account is removed here, without sending
 *   anything. A failed read, or an API without the route, removes nothing.
 *   Servers saved while signed out or on Free are sent once per sign-in (and
 *   after a lapse) before any comparison, so they aren't taken for removed.
 * - A body the API refuses (422) is dropped, as is a 404 from an API that
 *   doesn't have the route yet. A 5xx or a network failure retries. Nothing
 *   here ever removes a server from this device.
 */
import { ApiError } from '../api/client';
import { integrationsApi, type SavedServer, type SavedServerInput } from '../api/integrations';
import { loadAccount } from '../auth/session';
import { can } from '../auth/tier';
import { enqueue, listTasks } from '../sync/outbox';
import type { SyncTask } from '../types';
import { canonicalServerKey } from './address';
import type { Connection } from './connections';
import { hostIdFor, listServers, removeServerGoneFromAccount, serverHeaders } from './servers';

async function syncedAccount(): Promise<string | null> {
	const account = await loadAccount();
	return account && can.cloudSync(account.tier) ? account.id : null;
}

/** Queue sending this server's current state to the account. Needs Lite or Pro. */
export async function queueServerSync(hostId: string): Promise<void> {
	changes++;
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
		// Cleaned up as the hostId is (no trailing /). The port, when not the
		// default, is already part of it.
		url: canonicalServerKey(c.server!.url),
		port: null,
		username: c.server!.username || null,
		// Names only: the values are often a proxy's credentials, so another
		// device asks for them along with the password (as iOS sends them today).
		headers: Object.fromEntries(Object.keys(await serverHeaders(c)).map((n) => [n, '']))
	};
}

export async function runIntegrationTask(task: SyncTask): Promise<void> {
	const hostId = String(task.payload.hostId ?? '');
	if (!hostId) return;
	try {
		const local = await localServer(hostId);
		if (local) {
			const saved = await integrationsApi.put(await toInput(local, hostId));
			changes++;
			markOnAccount(hostId);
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
		// The API doesn't have saved servers yet: nothing to sync. Sent again once
		// it has them, before any comparison: else its first (empty) list would
		// remove every server here.
		if (err instanceof ApiError && err.status === 404) {
			forgetServersSent();
			routeMissing = true;
			return;
		}
		throw err;
	}
}

// ---------- the account is the truth ----------

/** The account whose servers were all sent since sign-in (or since its plan came back). */
const SENT_KEY = 'bookplayer.serversSent';

function sentFor(): string | null {
	try {
		return localStorage.getItem(SENT_KEY);
	} catch {
		return null;
	}
}

function markSent(accountId: string | null): void {
	try {
		if (accountId) localStorage.setItem(SENT_KEY, accountId);
		else localStorage.removeItem(SENT_KEY);
	} catch {
		// Without storage the servers are sent again next time: harmless.
	}
}

/**
 * The `hostId`s this device knows the account has: sent with success, or in
 * the last list read. Only these can be taken for removed elsewhere; a server
 * the account never got (refused, or its task dismissed) is never removed.
 */
const ON_ACCOUNT_KEY = 'bookplayer.serversOnAccount';

function onAccount(): Set<string> {
	try {
		return new Set(JSON.parse(localStorage.getItem(ON_ACCOUNT_KEY) ?? '[]') as string[]);
	} catch {
		return new Set();
	}
}

function setOnAccount(ids: Iterable<string>): void {
	try {
		localStorage.setItem(ON_ACCOUNT_KEY, JSON.stringify([...new Set(ids)]));
	} catch {
		// Without storage nothing is known to be on the account: nothing is removed.
	}
}

function markOnAccount(hostId: string): void {
	setOnAccount([...onAccount(), hostId.toLowerCase()]);
}

/** Bumped by every server change, so a comparison made across one is dropped. */
let changes = 0;

/** A PUT got 404 this session: nothing is sent again until the route answers. */
let routeMissing = false;

/** On sign-out or a lapse: servers saved from now on are sent again before any comparison. */
export function forgetServersSent(): void {
	markSent(null);
	try {
		localStorage.removeItem(ON_ACCOUNT_KEY);
	} catch {
		// Nothing stored to clear.
	}
}

async function serverTaskQueued(): Promise<boolean> {
	return (await listTasks()).some((t) => t.jobType === 'sync_integration');
}

/**
 * At each root refresh. Sends this device's servers once per sign-in, then
 * removes those another device removed from the account: only a server the
 * account was known to have, and only while no server change waits to be
 * sent or happened during the read.
 */
export async function removeServersGoneFromAccount(): Promise<void> {
	const accountId = await syncedAccount();
	if (!accountId) {
		forgetServersSent();
		return;
	}
	const local = await listServers();
	if (sentFor() !== accountId && routeMissing) {
		try {
			await integrationsApi.list();
			routeMissing = false;
		} catch {
			return;
		}
	}
	if (sentFor() !== accountId) {
		for (const h of new Set(local.map(hostIdFor))) await queueServerSync(h);
		markSent(accountId);
		return;
	}
	if (!local.length || (await serverTaskQueued())) return;
	const before = changes;
	let list: SavedServer[];
	try {
		list = await integrationsApi.list();
	} catch {
		// Offline, or an API without the route: nothing is taken for removed.
		return;
	}
	// A change made while the list was read is the newer one.
	if (changes !== before || (await syncedAccount()) !== accountId || (await serverTaskQueued()))
		return;
	cache = { accountId, list };
	const known = onAccount();
	setOnAccount(list.map((s) => s.hostId.toLowerCase()));
	const kept = new Set(list.map((s) => `${s.providerName} ${s.hostId.toLowerCase()}`));
	for (const c of local) {
		const id = hostIdFor(c).toLowerCase();
		if (known.has(id) && !kept.has(`${c.kind} ${id}`)) await removeServerGoneFromAccount(c);
	}
}

// ---------- restoring on another device ----------

/** The account's saved servers, as last fetched, and whose account they are. */
let cache: { accountId: string; list: SavedServer[] } | null = null;
let fetching: { accountId: string; list: Promise<SavedServer[]> } | null = null;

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
	if (fetching?.accountId !== accountId) {
		const run = {
			accountId,
			list: integrationsApi
				.list()
				.catch((err) => {
					if (err instanceof ApiError && err.status === 404) return [] as SavedServer[];
					throw err;
				})
				.then((list) => {
					cache = { accountId, list };
					return list;
				})
				.finally(() => {
					if (fetching === run) fetching = null;
				})
		};
		fetching = run;
	}
	return fetching.list;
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
	routeMissing = false;
}
