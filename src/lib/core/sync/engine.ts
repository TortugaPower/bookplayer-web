/**
 * Task handlers for the outbox plus the fetch/merge logic. Mirrors the
 * Android syncing repository: fetch_contents merges server rows into the
 * local store, sync_identifiers is the first sync after subscribing, update
 * tasks carry merged progress, and file tasks move bytes to presigned URLs.
 */
import { libraryApi, preferencesApi } from '../api/library';
import { ApiError, presignedExpiresAt, presignedIsFresh, putPresigned } from '../api/client';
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
import {
	allResources,
	getResource,
	mergeResourcesFromWire,
	queueResourceUpload
} from '../integrations/external';
import * as repo from '../library/repository';
import { audioRead } from '../library/audio';
import { runUpload } from './multipart';
import {
	ACCOUNTLESS_QUEUES,
	configureOutbox,
	enqueue,
	hasActiveTasks,
	ParkedError,
	repointTasks,
	startOutbox
} from './outbox';

const fetchThrottle = new Map<string, number>();
const FETCH_THROTTLE_MS = 30_000;
let lastIdentifiers = 0;

type ChangeListener = (event: 'fetched' | 'lastPlayed', payload?: SyncableItem | null) => void;
const listeners = new Set<ChangeListener>();
export function onSyncEvent(l: ChangeListener): () => void {
	listeners.add(l);
	return () => listeners.delete(l);
}

async function currentTier(): Promise<Tier> {
	return (await loadAccount())?.tier ?? Tier.FREE;
}

/** Gate: no account means the worker pauses. Hardcover and media-server work needs none. */
async function gate(queue: QueueKey): Promise<boolean> {
	return ACCOUNTLESS_QUEUES.includes(queue) || !!(await loadAccount());
}

export function initSync(): void {
	configureOutbox({ handler: handleTask, gate });
	void startOutbox();
}

// ---------- public enqueue helpers ----------

export async function requestFetch(
	relativePath: string,
	opts: { force?: boolean; allowDelete?: boolean } = {}
): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	const now = Date.now();
	const last = fetchThrottle.get(relativePath) ?? 0;
	if (!opts.force && now - last < FETCH_THROTTLE_MS) return;
	if (!opts.force && (await hasActiveTasks('sync'))) return;
	fetchThrottle.set(relativePath, now);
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

export async function requestPreferences(): Promise<void> {
	if (!can.cloudSync(await currentTier())) return;
	await enqueue('fetch_preferences', {}, 'fetch_preferences');
}

// ---------- handlers ----------

async function handleTask(task: SyncTask): Promise<void> {
	switch (task.jobType) {
		case 'fetch_contents':
			return fetchContents(
				String(task.payload.relativePath ?? ''),
				task.payload.allowDelete !== false
			);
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
			return uploadResource(task);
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
	const res = await libraryApi.contents(relativePath ? `${relativePath}/` : '', {
		sign: true,
		noLastItemPlayed: false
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
		await enqueue('match_uuids', { items: missingUuid }, 'match_uuids');
	for (const l of listeners) l('fetched');
	if (res.lastItemPlayed !== undefined)
		for (const l of listeners) l('lastPlayed', res.lastItemPlayed);
}

async function syncIdentifiers(): Promise<void> {
	const keys = new Set(await libraryApi.keys());
	await fetchContents('', false);
	const locals = await repo.allItems();
	const resources = await allResources();
	// Streamed books have no file here but are this library's own, so they register
	// like any other. Other fileless books are cloud copies with nothing to send.
	const streamed = new Set(
		resources.filter((r) => r.syncStatus === 'stream').map((r) => r.libraryItemUuid)
	);
	for (const item of locals) {
		if (keys.has(item.relativePath)) continue;
		if (item.type === ItemType.BOOK && !item.hasLocalFile && !streamed.has(item.uuid)) continue;
		await queueUploadMetadata(item, { withFile: item.hasLocalFile, withArtwork: true });
	}
	// Links made before subscribing, or while offline, reach the server here,
	// queued after the registrations above.
	for (const r of resources) await queueResourceUpload(r);
}

async function matchUuids(items: Record<string, string>): Promise<void> {
	const r = await libraryApi.matchUuids(items);
	for (const c of r.conflicts ?? []) {
		await repo.repointUuid(c.key, c.uuid);
		await repointTasks(c.key, c.uuid);
	}
}

async function uploadMetadata(task: SyncTask): Promise<void> {
	const item = await repo.getItem(String(task.payload.uuid));
	if (!item) return;
	// The registration's single presigned URL is for old clients; files go
	// through the multipart upload instead.
	await libraryApi.uploadMetadata(repo.toWire(item));
	if (task.payload.withFile && item.type === ItemType.BOOK) {
		await enqueue('upload_file', { uuid: item.uuid }, `upload_file:${item.uuid}`);
	} else if (item.type !== ItemType.BOOK) {
		await repo.putItem({ ...item, synced: true });
	}
	if (task.payload.withArtwork && (await repo.getArtwork(item.uuid))) {
		await enqueue('upload_artwork', { uuid: item.uuid }, `upload_artwork:${item.uuid}`);
	}
}

/** `account:uuid` of books already re-registered for a link, so another account starts fresh. */
const reregisteredForLink = new Set<string>();

/**
 * A link whose book the server lacks (item_not_found) re-registers the book
 * once per session and account, and queues the link again behind it; a second
 * miss parks it so the queue moves on. A link to a book no longer here is dropped.
 */
async function uploadResource(task: SyncTask): Promise<void> {
	const wire = task.payload as unknown as Parameters<typeof libraryApi.putExternal>[0];
	try {
		await libraryApi.putExternal(wire);
	} catch (err) {
		if (!(err instanceof ApiError) || err.code !== 'item_not_found') throw err;
		const item = await repo.getItem(wire.uuid);
		const link = item && (await getResource(item.uuid, wire.providerName));
		if (!item || !link) return;
		const key = `${(await loadAccount())?.id ?? ''}:${item.uuid}`;
		if (reregisteredForLink.has(key)) throw new ParkedError(`item_not_found: ${err.message}`);
		reregisteredForLink.add(key);
		await queueUploadMetadata(item, { withFile: item.hasLocalFile, withArtwork: true });
		await queueResourceUpload(link);
	}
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
