/**
 * Task handlers for the outbox plus the fetch/merge logic. Mirrors the
 * Android syncing repository: fetch_contents merges server rows into the
 * local store, sync_identifiers is the first sync after subscribing, update
 * tasks carry merged progress, and file tasks move bytes to presigned URLs.
 */
import { libraryApi, preferencesApi } from '../api/library';
import { presignedExpiresAt, presignedIsFresh, putPresigned } from '../api/client';
import { loadAccount } from '../auth/session';
import { can } from '../auth/tier';
import { getStore } from '../db';
import { extension, parentPath } from '../paths';
import { decodeSort, encodeSort, getSort, setSort, sortKeyFor } from '../settings';
import {
	ItemType,
	type LibraryItem,
	type QueueKey,
	type SyncTask,
	type SyncableItem,
	Tier
} from '../types';
import { mergeResourcesFromWire, queueResourceUpload, resourcesOf } from '../integrations/external';
import * as repo from '../library/repository';
import { audioRead } from '../library/audio';
import { runUpload } from './multipart';
import {
	ACCOUNTLESS_QUEUES,
	configureOutbox,
	dropTask,
	enqueue,
	hasActiveTasks,
	hasTask,
	queueStates,
	repointTasks,
	startOutbox,
	type GateResult
} from './outbox';
import { classifyFailure } from './failure';
import { serverPlayIsNewer } from './last-played';

const fetchThrottle = new Map<string, number>();
const FETCH_THROTTLE_MS = 30_000;
let lastIdentifiers = 0;

/** The root fetch's task id (`requestFetch('')`). */
const ROOT_FETCH = 'fetch:';
/** Plays waiting for the root fetch in flight (`waitForSyncInProgress`). */
const rootFetchWaiters = new Set<() => void>();
/** The resume check the last root fetch started: a waiting play waits for it too. */
let resumeWork: Promise<unknown> = Promise.resolve();
/**
 * The longest a play waits on the server, as on iOS and Android: a slow answer
 * must not hold playback. A book check answering later still applies (`waitForPlay`).
 */
const PLAY_WAIT_MS = 1_500;

/** A `lastPlayed` listener may return a promise: the resume it starts, which a waiting play awaits. */
type ChangeListener = (
	event: 'fetched' | 'lastPlayed',
	payload?: SyncableItem | null
) => void | Promise<void>;
const listeners = new Set<ChangeListener>();
export function onSyncEvent(l: ChangeListener): () => void {
	listeners.add(l);
	return () => listeners.delete(l);
}

async function currentTier(): Promise<Tier> {
	return (await loadAccount())?.tier ?? Tier.FREE;
}

/**
 * Gate, checked before every task: account queues need an account and a plan
 * that covers them, so a lapsed plan stops what was queued before it lapsed.
 * Hardcover and media-server work needs neither.
 */
async function gate(queue: QueueKey): Promise<GateResult> {
	if (ACCOUNTLESS_QUEUES.includes(queue)) return null;
	const account = await loadAccount();
	if (!account) return 'signed-out';
	const allowed = queue === 'file' ? can.upload(account.tier) : can.cloudSync(account.tier);
	return allowed ? null : 'needs-plan';
}

/**
 * The server says the plan doesn't cover a task: ask RevenueCat. A lapsed plan
 * runs the lapse path (queues cleared); Lite on a Pro-only task drops it;
 * anything else keeps the queues held until Retry or the next launch.
 */
async function verifyAccount(task: SyncTask): Promise<void> {
	const { auth } = await import('../auth/service');
	const account = await auth.refreshTier();
	if (!account || !can.cloudSync(account.tier)) return;
	if (task.queueKey === 'file' && !can.upload(account.tier)) await dropTask(task.id);
}

export function initSync(): void {
	configureOutbox({
		handler: handleTask,
		gate,
		classify: classifyFailure,
		onAccountPause: (task) => void verifyAccount(task).catch(() => {})
	});
	void startOutbox();
}

// ---------- public enqueue helpers ----------

export async function requestFetch(
	relativePath: string,
	opts: {
		force?: boolean;
		allowDelete?: boolean;
		/** The caller already checked the sync queue was idle. */
		idleChecked?: boolean;
	} = {}
): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	const now = Date.now();
	const last = fetchThrottle.get(relativePath) ?? 0;
	if (!opts.force && now - last < FETCH_THROTTLE_MS) return;
	if (!opts.force && !opts.idleChecked && (await hasActiveTasks('sync'))) return;
	fetchThrottle.set(relativePath, now);
	// The root fetch brings preferences along, as iOS does with each list sync.
	if (!relativePath) void requestPreferences();
	await enqueue(
		'fetch_contents',
		{ relativePath, allowDelete: opts.allowDelete ?? true },
		`fetch:${relativePath}`
	);
}

export async function requestIdentifiersSync(): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	if (Date.now() - lastIdentifiers < 30_000) return;
	lastIdentifiers = Date.now();
	await enqueue('sync_identifiers', {}, 'sync_identifiers');
}

export async function queueUpdate(item: LibraryItem): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	await enqueue(
		'update',
		repo.toProgressWire(item) as unknown as Record<string, unknown>,
		`update:${item.uuid}`
	);
}

/**
 * Finished, unfinished or back to the start: the position you set, sent without
 * a play time, as iOS and Android send these. It isn't a play, and the server
 * holds back position and finished from an update played before the play it
 * already has, so a copy here older than another device's play would lose it.
 */
export async function queuePositionChange(item: LibraryItem): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	const change = repo.toProgressWire(item);
	// Left out, not blanked: merged into a progress update still queued, that
	// update's play time stays, as on iOS.
	delete change.lastPlayDateTimestamp;
	await enqueue('update', change as unknown as Record<string, unknown>, `update:${item.uuid}`);
}

export async function queueFullUpdate(item: LibraryItem): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	await enqueue(
		'update',
		repo.toWire(item) as unknown as Record<string, unknown>,
		`update:${item.uuid}`
	);
}

export async function queueUploadMetadata(
	item: LibraryItem,
	opts: { withFile?: boolean; withArtwork?: boolean } = {}
): Promise<void> {
	const tier = await currentTier();
	if (!can.cloudSync(tier)) return;
	await enqueue(
		'upload_metadata',
		{
			uuid: item.uuid,
			withFile: !!opts.withFile && can.upload(tier),
			withArtwork: !!opts.withArtwork && can.upload(tier)
		},
		`upload_metadata:${item.uuid}`
	);
}

export async function queueArtworkUpload(item: LibraryItem): Promise<void> {
	if (!can.upload(await currentTier())) return;
	await enqueue('upload_artwork', { uuid: item.uuid }, `upload_artwork:${item.uuid}`);
}

export async function queueMove(item: LibraryItem, destination: LibraryItem | null): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	await enqueue('move', {
		uuid: item.uuid,
		origin: item.uuid,
		destination: destination?.uuid ?? ''
	});
}

export async function queueRename(item: LibraryItem, newName: string): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	await enqueue('rename_folder', { uuid: item.uuid, relativePath: item.relativePath, newName });
}

export async function queueDelete(items: LibraryItem[], shallow = false): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	for (const it of items)
		await enqueue(shallow ? 'delete_shallow' : 'delete', {
			uuid: it.uuid,
			relativePath: it.relativePath
		});
}

export async function queueBookmark(
	item: LibraryItem,
	bookmark: { id: string; time: number; note: string | null; active: boolean }
): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	await enqueue(
		bookmark.active ? 'set_bookmark' : 'delete_bookmark',
		{
			key: item.relativePath,
			uuid: item.uuid,
			time: Math.round(bookmark.time),
			note: bookmark.note,
			active: bookmark.active
		},
		`bookmark:${bookmark.id}`
	);
}

export async function queueSortPreference(folderUuid: string | null): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	const key = sortKeyFor(folderUuid);
	await enqueue('upload_preference', { key, sort: encodeSort(getSort(folderUuid)) }, `pref:${key}`);
}

const BOOKMARKS_THROTTLE_MS = 30_000;
const bookmarksPulled = new Map<string, number>();

/**
 * A book's bookmarks from other devices, pulled while its bookmarks are on
 * screen, as iOS does. At most every 30 s per book, and skipped while sync
 * work is queued, so one still on its way up isn't taken for the server's view.
 */
export async function pullBookmarks(uuid: string): Promise<void> {
	const item = await repo.getItem(uuid);
	if (!item || item.type === ItemType.FOLDER) return;
	if (Date.now() - (bookmarksPulled.get(uuid) ?? 0) < BOOKMARKS_THROTTLE_MS) return;
	if (!can.cloudSync(await currentTier())) return;
	if (await hasActiveTasks('sync')) return;
	bookmarksPulled.set(uuid, Date.now());
	try {
		await repo.mergeRemoteBookmarks(
			item.uuid,
			await libraryApi.bookmarks(item.uuid, item.relativePath)
		);
	} catch (err) {
		console.warn('Bookmarks pull failed', err);
	}
}

/** Preferences are pulled at most this often unless forced (login), as on iOS. */
const PREFERENCES_COOLDOWN_MS = 60_000;
let lastPreferences = 0;

export async function requestPreferences(opts: { force?: boolean } = {}): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	if (!opts.force && Date.now() - lastPreferences < PREFERENCES_COOLDOWN_MS) return;
	lastPreferences = Date.now();
	await enqueue('fetch_preferences', {}, 'fetch_preferences');
}

/**
 * The tab or window is back in front: catch up on what other devices changed,
 * as iOS does on returning to the foreground: the root (last-played and
 * preferences) and the folder on screen. Idle is checked once for both, so
 * the root's fetch doesn't make the folder's look busy. Each keeps its
 * throttle, so switching tabs back and forth costs nothing extra.
 */
export async function refreshOnReturn(openFolder: string | null = null): Promise<void> {
	if (!(await hasActiveTasks('sync'))) {
		await requestFetch('', { idleChecked: true });
		if (openFolder) await requestFetch(openFolder, { idleChecked: true });
	}
	if (passIsDue()) await requestIdentifiersSync();
}

/**
 * A play waits for the root fetch in flight first, as iOS's play waits for its
 * list's fetch (`prepareForPlayback` → `waitForSyncInProgress`): its last-played
 * may move the player to another device's newer position, which the play then
 * starts from instead of sending this device's older one. Nothing waits when no
 * root fetch is queued or running, or when the sync queue can't run it now
 * (offline, signed out, held by the plan, stopped or waiting to retry). A
 * failed fetch lets the play go, as on iOS. True when it waited for a fetch.
 */
export async function waitForSyncInProgress(): Promise<boolean> {
	let release = () => {};
	const fetched = new Promise<void>((resolve) => {
		const timer = setTimeout(() => release(), PLAY_WAIT_MS);
		release = () => {
			clearTimeout(timer);
			rootFetchWaiters.delete(release);
			resolve();
		};
		// Before the checks below, so a fetch finishing meanwhile still releases it.
		rootFetchWaiters.add(release);
	});
	const task = await (await getStore()).getOneByIndex<SyncTask>('sync_tasks', 'taskID', ROOT_FETCH);
	const queue = queueStates().sync;
	const inFlight =
		(task?.status === 'PENDING' || task?.status === 'RUNNING') &&
		(queue === 'running' || queue === 'idle');
	if (!inFlight) release();
	await fetched;
	// A resume the fetch already started (loading the newer position) finishes first.
	await resumeWork;
	return inFlight;
}

/**
 * The server's copy of `item`, stored here when it was played after `item` was
 * (whole seconds, as iOS compares): another device listened on. Only the play
 * moves (position, progress, finished, play time), forward or back. Null when it
 * wasn't newer, offline, without a sync plan, or when the server doesn't have it.
 */
async function adoptNewerPlay(item: LibraryItem): Promise<LibraryItem | null> {
	if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
	if (!can.cloudSync(await currentTier())) return null;
	let wire: SyncableItem | undefined;
	try {
		const res = await libraryApi.contents(item.relativePath, {
			uuid: item.uuid,
			noLastItemPlayed: true
		});
		wire = res.content?.[0];
	} catch {
		return null;
	}
	if (!wire || wire.uuid !== item.uuid) return null;
	const local = await repo.getItem(item.uuid);
	if (!local) return null;
	const { item: server } = repo.mergeFromWire(local, wire);
	if (!serverPlayIsNewer(server, item)) return null;
	const adopted: LibraryItem = {
		...local,
		currentTime: server.currentTime,
		lastPlayDate: server.lastPlayDate,
		percentCompleted: server.percentCompleted,
		isFinished: server.isFinished
	};
	await repo.putItem(adopted);
	return adopted;
}

/**
 * What a play you asked for waits for, up to PLAY_WAIT_MS, as on iOS and Android:
 * the root fetch in flight (its last-played may move or switch the book) and the
 * server's own copy of this book, so pressing play right after another device
 * listened starts from where it stopped instead of sending this device's older
 * spot as the newest. The copy is compared with `item` as it was when play was
 * pressed. One that answers after the wait still applies: it's stored, and
 * `onLate` gets it to move the player mid-playback, as a root fetch's reload does.
 * Resolves to the book's stored row, which either may have moved.
 */
export async function waitForPlay(
	item: LibraryItem,
	onLate: (adopted: LibraryItem) => void | Promise<void>
): Promise<LibraryItem | null> {
	const checked = adoptNewerPlay(item);
	const inTime = await Promise.race([
		Promise.all([waitForSyncInProgress(), checked]).then(() => true),
		new Promise<false>((resolve) => setTimeout(() => resolve(false), PLAY_WAIT_MS))
	]);
	if (!inTime) void checked.then((adopted) => adopted && onLate(adopted));
	return (await repo.getItem(item.uuid)) ?? null;
}

// ---------- handlers ----------

async function handleTask(task: SyncTask): Promise<void> {
	switch (task.jobType) {
		case 'fetch_contents': {
			const relativePath = String(task.payload.relativePath ?? '');
			try {
				return await fetchContents(relativePath, task.payload.allowDelete !== false);
			} finally {
				// Done or failed, a waiting play goes on (the resume it started is in resumeWork).
				if (!relativePath) for (const release of [...rootFetchWaiters]) release();
			}
		}
		case 'sync_identifiers':
			return syncIdentifiers();
		case 'update':
			await libraryApi.update(task.payload as unknown as SyncableItem);
			return;
		case 'upload_metadata':
			return uploadMetadata(task);
		case 'upload_file':
			return uploadFile(task);
		case 'upload_artwork':
			return uploadArtwork(String(task.payload.uuid));
		case 'move':
			await libraryApi.move(
				String(task.payload.origin),
				String(task.payload.destination),
				String(task.payload.uuid)
			);
			return;
		case 'rename_folder':
			await libraryApi.rename(
				String(task.payload.relativePath),
				String(task.payload.newName),
				String(task.payload.uuid)
			);
			return;
		case 'delete':
			await libraryApi.delete(String(task.payload.relativePath), String(task.payload.uuid));
			return;
		case 'delete_shallow':
			await libraryApi.deleteShallow(String(task.payload.relativePath), String(task.payload.uuid));
			return;
		case 'set_bookmark':
		case 'delete_bookmark':
			await libraryApi.setBookmark({
				key: String(task.payload.key),
				uuid: String(task.payload.uuid),
				time: Number(task.payload.time),
				note: (task.payload.note as string | null) ?? null,
				active: task.jobType === 'set_bookmark'
			});
			return;
		case 'match_uuids':
			return matchUuids(task.payload.items as Record<string, string>);
		case 'upload_preference':
			await preferencesApi.patch([
				{ key: String(task.payload.key), value: { sort: String(task.payload.sort) } }
			]);
			return;
		case 'fetch_preferences':
			return fetchPreferences();
		case 'download_file':
			return; // handled by the download module
		case 'upload_external_resource':
			// The server answers success with nothing stored for a book it doesn't
			// have, so a link queued before its book's registration is simply dropped.
			await libraryApi.putExternal(
				task.payload as unknown as Parameters<typeof libraryApi.putExternal>[0]
			);
			return;
		case 'delete_external_resource':
			await libraryApi.deleteExternal({
				uuid: String(task.payload.uuid),
				providerName: String(task.payload.providerName),
				providerId: String(task.payload.providerId)
			});
			return;
		case 'hardcover_auto_match':
		case 'hardcover_update_status':
			return (await import('../integrations/hardcover-sync')).runHardcoverTask(task);
		case 'external_update':
			return (await import('../integrations/media-sync')).runServerTask(task);
	}
}

async function fetchContents(relativePath: string, allowDelete: boolean): Promise<void> {
	// Signed: under the API version we send, the server only includes cover
	// (thumbnail) and file links when asked to sign them.
	// Last-played only with the root, as on iOS: every folder fetch would
	// otherwise run the resume check again.
	const res = await libraryApi.contents(relativePath ? `${relativePath}/` : '', {
		sign: true,
		noLastItemPlayed: relativePath !== ''
	});
	const serverItems = res.content ?? [];
	const missingUuid: Record<string, string> = {};
	const merged: LibraryItem[] = [];
	for (const w of serverItems) {
		const local = await repo.getItemByPath(w.relativePath);
		const { item, uuidChanged, needsUuid } = repo.mergeFromWire(local, w);
		if (uuidChanged) {
			await repo.repointUuid(uuidChanged, item.uuid);
			await repointTasks(uuidChanged, item.uuid);
		}
		if (needsUuid) missingUuid[item.relativePath] = item.uuid;
		merged.push(item);
	}
	await repo.putItems(merged);
	for (let i = 0; i < serverItems.length; i++) {
		const links = serverItems[i].externalResources;
		if (links) await mergeResourcesFromWire(merged[i].uuid, links);
	}
	if (allowDelete) {
		const serverPaths = new Set(serverItems.map((w) => w.relativePath));
		const locals = await repo.childrenOf(relativePath);
		for (const l of locals) {
			if (!serverPaths.has(l.relativePath) && l.synced) await repo.deleteItemDeep(l.uuid);
		}
	}
	if (relativePath) await repo.rollupPath(relativePath);
	if (Object.keys(missingUuid).length)
		// Pending matches from earlier fetches keep their entries.
		await enqueue('match_uuids', { items: missingUuid }, 'match_uuids', (before, after) => ({
			items: {
				...(before.items as Record<string, string>),
				...(after.items as Record<string, string>)
			}
		}));
	for (const l of listeners) void l('fetched');
	if (!relativePath && res.lastItemPlayed !== undefined)
		resumeWork = Promise.allSettled([...listeners].map((l) => l('lastPlayed', res.lastItemPlayed)));
}

/** When the missing-items pass last finished, so it runs again weekly as on iOS. */
const PASS_KEY = 'bookplayer.missingItemsPass';
const PASS_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

function passIsDue(): boolean {
	try {
		return Date.now() - Number(localStorage.getItem(PASS_KEY) ?? 0) > PASS_EVERY_MS;
	} catch {
		return false;
	}
}

/**
 * The missing-items pass (the API's docs/multipart-uploads.md), as iOS runs
 * it: after merging the root, ask the server about every local uuid.
 * - `unknown` (no row has it, active or deleted): match its uuid, then
 *   register it like an import, parents first, with its links (bookmarks
 *   follow the registration). A book deleted on another device keeps its
 *   uuid on the server, so it isn't brought back.
 * - `unsynced` (a book with no file in storage): on Pro, upload the file if
 *   it's here.
 */
async function syncIdentifiers(): Promise<void> {
	await fetchContents('', false);
	const locals = await repo.allItems();
	if (locals.length) {
		const status = await libraryApi.status(locals.map((i) => i.uuid));
		const unknown = new Set(status.unknown.map((u) => u.toLowerCase()));
		const missing = locals
			.filter((i) => unknown.has(i.uuid.toLowerCase()))
			.sort((a, b) => a.relativePath.split('/').length - b.relativePath.split('/').length);
		if (missing.length) {
			// A legacy row at the same path takes the uuid; another uuid there is adopted.
			await matchUuids(Object.fromEntries(missing.map((i) => [i.relativePath, i.uuid])));
			for (const before of missing) {
				const item = (await repo.getItemByPath(before.relativePath)) ?? before;
				await queueUploadMetadata(item, { withFile: item.hasLocalFile, withArtwork: true });
				for (const r of await resourcesOf(item.uuid)) await queueResourceUpload(r);
			}
		}
		if (can.upload(await currentTier())) {
			const unsynced = new Set(status.unsynced.map((u) => u.toLowerCase()));
			for (const i of locals) {
				if (i.type !== ItemType.BOOK || !i.hasLocalFile || !unsynced.has(i.uuid.toLowerCase()))
					continue;
				// A book still uploading is unsynced too: queuing it again would start
				// a second full upload once the first one finishes.
				const taskID = `upload_file:${i.uuid}`;
				if (!(await hasTask(taskID))) await enqueue('upload_file', { uuid: i.uuid }, taskID);
			}
		}
	}
	try {
		localStorage.setItem(PASS_KEY, String(Date.now()));
	} catch {
		// Private mode: the pass runs at the next sign-in or plan change instead.
	}
}

/** The server takes at most this many entries per request. */
const MATCH_BATCH = 1000;

async function matchUuids(items: Record<string, string>): Promise<void> {
	const entries = Object.entries(items);
	for (let i = 0; i < entries.length; i += MATCH_BATCH) {
		const r = await libraryApi.matchUuids(Object.fromEntries(entries.slice(i, i + MATCH_BATCH)));
		for (const c of r.conflicts ?? []) {
			await repo.repointUuid(c.key, c.uuid);
			await repointTasks(c.key, c.uuid);
		}
	}
}

async function uploadMetadata(task: SyncTask): Promise<void> {
	const item = await repo.getItem(String(task.payload.uuid));
	if (!item) return;
	// The registration's single presigned URL is for old clients; files go
	// through the multipart upload instead.
	await libraryApi.uploadMetadata(repo.toWire(item));
	// The plan as it is now, not when the registration was queued: one that went
	// from Pro to Lite meanwhile would otherwise queue uploads Lite can't run
	// (Android checks here too; iOS drops them when they run).
	const uploads = can.upload(await currentTier());
	if (task.payload.withFile && item.type === ItemType.BOOK) {
		if (uploads) await enqueue('upload_file', { uuid: item.uuid }, `upload_file:${item.uuid}`);
	} else if (item.type !== ItemType.BOOK) {
		await repo.putItem({ ...item, synced: true });
	}
	if (uploads && task.payload.withArtwork && (await repo.getArtwork(item.uuid))) {
		await enqueue('upload_artwork', { uuid: item.uuid }, `upload_artwork:${item.uuid}`);
	}
	// Its bookmarks follow it, as on iOS: ones made before subscribing reach the server.
	if (item.type !== ItemType.FOLDER)
		for (const b of await repo.bookmarksOf(item.uuid)) await queueBookmark(item, b);
}

/** Multipart upload to S3 (sync/multipart.ts); the server confirms with `complete`. */
async function uploadFile(task: SyncTask): Promise<void> {
	const item = await repo.getItem(String(task.payload.uuid));
	if (!item || item.type !== ItemType.BOOK) return;
	// PRO only; a tier that lapsed drops the task.
	if (!can.upload(await currentTier())) return;
	await runUpload(task, item, {
		readFile: (i) => audioRead(i),
		markSynced: async (i) => {
			const fresh = (await repo.getItem(i.uuid)) ?? i;
			await repo.putItem({ ...fresh, synced: true });
		},
		reregister: (i) => queueUploadMetadata(i, { withFile: true, withArtwork: true })
	});
}

async function uploadArtwork(uuid: string): Promise<void> {
	const item = await repo.getItem(uuid);
	const blob = await repo.getArtwork(uuid);
	if (!item || !blob) return;
	const thumbnail_name = `${uuid}.jpg`;
	const first = await libraryApi.thumbnailSet({
		relativePath: item.relativePath,
		thumbnail_name,
		uuid,
		uploaded: false
	});
	if (!first.thumbnail_url) throw new Error('No presigned URL for artwork');
	await putPresigned(first.thumbnail_url, blob, blob.type || 'image/jpeg');
	await libraryApi.thumbnailSet({
		relativePath: item.relativePath,
		thumbnail_name,
		uuid,
		uploaded: true
	});
}

async function fetchPreferences(): Promise<void> {
	const tasks = await (
		await getStore()
	).getByIndex<SyncTask>('sync_tasks', 'queueKey', 'preferences');
	const pending = tasks.some((t) => t.jobType === 'upload_preference' && t.status !== 'COMPLETED');
	if (pending) return;
	const entries = await preferencesApi.get('library_sort:');
	for (const e of entries) {
		const folderUuid = e.key === 'library_sort:default' ? null : e.key.replace('library_sort:', '');
		const raw = (e.value as { sort?: string }).sort;
		if (raw) setSort(folderUuid, decodeSort(raw));
	}
	for (const l of listeners) l('fetched');
}

/** Get a playable URL for a cloud book, re-signing when the stored one is stale. */
export async function freshRemoteURL(item: LibraryItem, force = false): Promise<string | null> {
	// Reuse only a signed link that is still valid. A link with no expiry may be
	// a proxy link saved under another API version, so ask again.
	if (!force && item.remoteURL && presignedExpiresAt(item.remoteURL) !== null)
		if (presignedIsFresh(item.remoteURL)) return item.remoteURL;
	const res = await libraryApi.contents(item.relativePath, {
		sign: true,
		uuid: item.uuid,
		noLastItemPlayed: true
	});
	const w = res.content?.find((c) => c.relativePath === item.relativePath) ?? res.content?.[0];
	if (!w?.url) return null;
	await repo.putItem({ ...item, remoteURL: w.url, artworkURL: w.thumbnail ?? item.artworkURL });
	return w.url;
}

export function mimeFor(path: string): string {
	switch (extension(path)) {
		case 'mp3':
			return 'audio/mpeg';
		case 'm4a':
		case 'm4b':
		case 'mp4':
		case 'm4v':
			return 'audio/mp4';
		case 'aac':
			return 'audio/aac';
		case 'ogg':
		case 'oga':
		case 'opus':
			return 'audio/ogg';
		case 'flac':
			return 'audio/flac';
		case 'wav':
			return 'audio/wav';
		case 'webm':
			return 'audio/webm';
		default:
			return 'application/octet-stream';
	}
}

/** Roll up and queue updates for every parent folder after a progress save. */
export async function rollupAndQueue(item: LibraryItem): Promise<void> {
	const changed = await repo.rollupPath(parentPath(item.relativePath));
	for (const c of changed) await queueUpdate(c);
}
