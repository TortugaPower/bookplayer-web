/**
 * Media servers saved on the BookPlayer account (/v1/user/integrations), so a
 * new device can connect to a streamed book's server with only its password.
 * Behaves as iOS does (TortugaPower/BookPlayer#1730); every client matches it.
 *
 * - Connecting, signing in again or removing a server queues one task per
 *   `hostId`. The task carries only the id and provider. When it runs, it
 *   sends what this device has under that id then: the server's details
 *   (PUT), or a DELETE when none is left. Only removing a server by hand
 *   deletes it from the account, for every device.
 * - The password or token is never sent, nor custom headers' values: only
 *   their names, so another device asks for the values with the password.
 * - The account is the truth, as for the library: at a root refresh (at most
 *   every 5 minutes), a server here the account was seen to list and no
 *   longer lists, two checks in a row, was removed on another device and is
 *   removed here, without sending anything or signing out of it. One the
 *   account never listed is sent instead (once per launch). A failed read, or
 *   an API without the route, changes nothing.
 * - Servers saved while signed out or on Free are sent once per sign-in (and
 *   after a lapse), except those the account was already seen to list.
 */
import { ApiError } from '../api/client';
import { integrationsApi, type SavedServer, type SavedServerInput } from '../api/integrations';
import { loadAccount } from '../auth/session';
import { can } from '../auth/tier';
import { ACCOUNT_CODES } from '../sync/failure';
import { ACCOUNTLESS_QUEUES, enqueue, listTasks } from '../sync/outbox';
import type { SyncTask } from '../types';
import { canonicalServerKey, savedServerUrl } from './address';
import type { Connection } from './connections';
import { uuid } from '../id';
import {
	hostIdFor,
	listServers,
	removeServerGoneFromAccount,
	serverHeaders,
	setServerUuid
} from './servers';

/**
 * What older builds saved as every Audiobookshelf server's hostId (its
 * `serverSettings.id`, the same on all of them): an entry under it names no
 * server, so it's never offered.
 */
const NO_SERVER_HOST_ID = 'server-settings';

async function syncedAccount(): Promise<string | null> {
	const account = await loadAccount();
	return account && can.cloudSync(account.tier) ? account.id : null;
}

/** Queue sending this server's current state to the account. Needs Lite or Pro. */
export async function queueServerSync(hostId: string, providerName: string): Promise<void> {
	changes++;
	if (!hostId || !(await syncedAccount())) return;
	// Removed here: stop offering it as saved before the DELETE has run.
	if (!(await localServer(hostId, providerName))) forget(hostId);
	await enqueue('sync_integration', { hostId, providerName }, `integration:${hostId}`);
}

/** The server this device has under `hostId`: the newest account added, when several. */
async function localServer(hostId: string, providerName?: string): Promise<Connection | null> {
	return (
		(await listServers())
			.filter((c) => hostIdFor(c) === hostId && (!providerName || c.kind === providerName))
			.at(-1) ?? null
	);
}

async function toInput(c: Connection, hostId: string): Promise<SavedServerInput> {
	return {
		uuid: c.server!.uuid ?? null,
		hostId,
		providerName: c.kind,
		// The port, when not the default, is already part of it.
		url: savedServerUrl(c.server!.url),
		port: null,
		username: c.server!.username || null,
		// Names only: the values are often a proxy's credentials, so another
		// device asks for them along with the password.
		headers: Object.fromEntries(Object.keys(await serverHeaders(c)).map((n) => [n, '']))
	};
}

export async function runIntegrationTask(task: SyncTask): Promise<void> {
	const hostId = String(task.payload.hostId ?? '');
	const providerName = task.payload.providerName ? String(task.payload.providerName) : undefined;
	if (!hostId) return;
	try {
		const local = await localServer(hostId, providerName);
		if (local) {
			const saved = await putServer(await toInput(local, hostId), local.kind);
			changes++;
			if (saved) remember(saved);
		} else {
			await integrationsApi.remove(hostId);
			forget(hostId);
		}
	} catch (err) {
		if (!(err instanceof ApiError) || err.status < 400 || err.status >= 500) throw err;
		// An API without the route answers Express's HTML 404: nothing to sync.
		if (err.status === 404 && typeof err.body === 'string') return;
		// Uncoded answers retry; the account codes go through the account check.
		if (!err.code || ACCOUNT_CODES.has(err.code)) throw err;
		// Never succeeds as sent, and a parked task would hold up library sync.
		console.warn(`The account refused the saved server ${hostId}: ${err.message}`);
	}
}

/**
 * PUT, then take the account's uuid when it kept another (two devices
 * connected the server on their own). A uuid already naming another of the
 * account's servers gets a new one, sent once more; a second conflict drops.
 */
async function putServer(input: SavedServerInput, kind: string): Promise<SavedServer | null> {
	let sent = input;
	let saved: SavedServer | null;
	try {
		saved = await integrationsApi.put(sent);
	} catch (err) {
		if (!(err instanceof ApiError && err.status === 409 && err.code === 'uuid_conflict')) throw err;
		sent = { ...input, uuid: uuid().toLowerCase() };
		await setServerUuid(kind, input.hostId, sent.uuid!);
		saved = await integrationsApi.put(sent);
	}
	if (saved?.uuid && saved.uuid !== sent.uuid?.toLowerCase())
		await setServerUuid(kind, input.hostId, saved.uuid);
	return saved;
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
 * The lowercased `hostId`s of this device's servers the account was seen to
 * list. Only these can be taken for removed elsewhere. Kept across a lapse
 * (one removed on another device meanwhile mustn't be sent back), cleared on
 * sign-out. Kept with its account: another account's list counts as empty
 * (one deleted, or dropped because its token couldn't be read).
 */
const CONFIRMED_KEY = 'bookplayer.serversConfirmed';

function confirmedHosts(accountId: string): Set<string> {
	try {
		const stored = JSON.parse(localStorage.getItem(CONFIRMED_KEY) ?? 'null') as {
			accountId?: string;
			hosts?: string[];
		} | null;
		return new Set(stored?.accountId === accountId ? (stored.hosts ?? []) : []);
	} catch {
		return new Set();
	}
}

function setConfirmed(accountId: string, ids: Iterable<string>): void {
	try {
		localStorage.setItem(CONFIRMED_KEY, JSON.stringify({ accountId, hosts: [...new Set(ids)] }));
	} catch {
		// Without storage nothing is confirmed: nothing is removed.
	}
}

/** Bumped by every server change, so a comparison made across one is dropped. */
let changes = 0;

/** At most one account check every 5 minutes: a list shown again and again reads it once. */
const CHECK_INTERVAL_MS = 5 * 60_000;
let lastCheck: number | null = null;
/** Hosts the last check found gone: removed only when the next one does too. */
let missingOnce = new Set<string>();
/** Hosts the check sent this launch: one the API refuses isn't sent on every check. */
const sentByCheck = new Set<string>();

/** On sign-out or a lapse: this device's servers are sent again at the next refresh. */
export function forgetServersSent(): void {
	markSent(null);
}

/** On sign-out only: the next account starts with nothing confirmed. */
export function forgetConfirmedServers(): void {
	try {
		localStorage.removeItem(CONFIRMED_KEY);
	} catch {
		// Nothing stored to clear.
	}
}

/** A library change waits to reach the account: what it lists may be behind. */
async function syncQueued(): Promise<boolean> {
	// A parked task waits for the next launch (or Retry): it isn't on its way,
	// and holding the check that long would leave removed servers here.
	return (await listTasks()).some(
		(t) => !ACCOUNTLESS_QUEUES.includes(t.queueKey) && t.status !== 'FAILED'
	);
}

interface Host {
	hostId: string;
	providerName: string;
}

const hostKey = (providerName: string, hostId: string) => `${providerName}|${hostId.toLowerCase()}`;

/** This device's servers, one per provider and host. */
async function localHosts(): Promise<Host[]> {
	const hosts = new Map<string, Host>();
	for (const c of await listServers()) {
		const hostId = hostIdFor(c);
		hosts.set(hostKey(c.kind, hostId), { hostId, providerName: c.kind });
	}
	return [...hosts.values()];
}

/**
 * At each root refresh. Sends this device's servers once per sign-in, then
 * compares them with the account's: removes those another device removed,
 * and sends those the account never got.
 */
export async function removeServersGoneFromAccount(now = Date.now()): Promise<void> {
	const accountId = await syncedAccount();
	if (!accountId) {
		forgetServersSent();
		return;
	}
	const local = await localHosts();
	if (sentFor() !== accountId) {
		const confirmed = confirmedHosts(accountId);
		for (const h of local)
			if (!confirmed.has(h.hostId.toLowerCase())) await queueServerSync(h.hostId, h.providerName);
		markSent(accountId);
	}
	if (lastCheck !== null && now - lastCheck < CHECK_INTERVAL_MS) return;
	if (!local.length || (await syncQueued())) return;
	// Claimed only by a read: a busy queue doesn't cost a 5-minute wait.
	lastCheck = now;
	const before = changes;
	let list: SavedServer[];
	try {
		list = await integrationsApi.list();
	} catch {
		// Offline, or an API without the route: nothing changes.
		return;
	}
	// A change made while the list was read is the newer one.
	if (changes !== before || (await syncedAccount()) !== accountId || (await syncQueued())) return;
	cache = { accountId, list };

	const confirmed = confirmedHosts(accountId);
	const listed = new Set(list.map((s) => hostKey(s.providerName, s.hostId)));
	const lower = (h: Host) => h.hostId.toLowerCase();
	const missing = local.filter((h) => !listed.has(hostKey(h.providerName, h.hostId)));
	const gone = missing.filter((h) => confirmed.has(lower(h)));
	// Gone twice in a row: a removal, not a passing glitch in what the account answered.
	const removed = gone.filter((h) => missingOnce.has(lower(h)));
	missingOnce = new Set(gone.map(lower));
	const unsent = missing.filter((h) => !confirmed.has(lower(h)) && !sentByCheck.has(lower(h)));
	for (const h of unsent) sentByCheck.add(lower(h));

	// What the account holds of this device's servers, plus those gone only once so far.
	const held = new Set(local.map(lower));
	for (const h of missing) held.delete(lower(h));
	for (const h of gone) held.add(lower(h));
	for (const h of removed) held.delete(lower(h));
	setConfirmed(accountId, held);

	for (const h of unsent) await queueServerSync(h.hostId, h.providerName);
	if (!removed.length) return;
	const drop = new Set(removed.map((h) => hostKey(h.providerName, h.hostId)));
	for (const c of await listServers())
		if (drop.has(hostKey(c.kind, hostIdFor(c)))) await removeServerGoneFromAccount(c);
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

/** Entries that name a server this app can sign in to. */
const offerable = (s: SavedServer) =>
	(s.providerName === 'jellyfin' || s.providerName === 'audiobookshelf') &&
	s.hostId.toLowerCase() !== NO_SERVER_HOST_ID;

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

/** After sign-in: have the saved servers at hand for Media Servers. */
export async function prefetchSavedServers(): Promise<void> {
	const accountId = await syncedAccount();
	if (!accountId) return;
	await fetchSaved(accountId).catch((err) =>
		console.warn('Could not fetch the saved media servers', err)
	);
}

/** How long a streamed book's prompt waits for the account's list. */
const LOOKUP_TIMEOUT_MS = 5_000;

/**
 * The saved server a streamed book with no server here comes from, to offer
 * signing in to it: the entry with that `hostId`, else one at that address
 * (a book imported before its Jellyfin server reported an id). Read fresh
 * every time (another device may have saved it since). Null when there is
 * none, or when it can't be read now: the usual add-a-server prompt then.
 */
export async function savedServerFor(
	hostId: string,
	providerName: string
): Promise<SavedServer | null> {
	const accountId = await syncedAccount();
	if (!accountId || !hostId) return null;
	let list: SavedServer[];
	try {
		list = await integrationsApi.list(AbortSignal.timeout(LOOKUP_TIMEOUT_MS));
	} catch (err) {
		console.warn('Could not fetch the saved media servers', err);
		return null;
	}
	const host = hostId.toLowerCase();
	const candidates = list.filter((s) => s.providerName === providerName && offerable(s));
	return (
		candidates.find((s) => s.hostId.toLowerCase() === host) ??
		candidates.find((s) => canonicalServerKey(s.url) === host) ??
		null
	);
}

/**
 * The account's saved servers that have no server on this device, to offer
 * signing in to them with only the password. `fresh` fetches again (another
 * device may have saved one since); a failed fetch falls back to the last
 * list, never to "none saved". Empty while sync is off, so removing one
 * always reaches the account.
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
	// it under another id).
	const local = await listServers();
	const ids = new Set(local.map((c) => hostIdFor(c).toLowerCase()));
	const urls = new Set(local.map((c) => canonicalServerKey(c.server!.url)));
	return list.filter(
		(s) => offerable(s) && !ids.has(s.hostId.toLowerCase()) && !urls.has(canonicalServerKey(s.url))
	);
}

/** Tests only. */
export function resetSavedServersCache(): void {
	cache = null;
	fetching = null;
	lastCheck = null;
	missingOnce = new Set();
	sentByCheck.clear();
}
