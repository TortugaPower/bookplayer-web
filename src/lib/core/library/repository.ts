/**
 * Local library store: CRUD, folder rollup, sorting, search, wire mapping,
 * and the fetch-merge rules from the Android sync engine. Persistence goes
 * through the Store interface (IndexedDB in browsers, SQLite on desktop).
 */
import { getStore, kvGet, kvSet } from '../db';
import { uuid } from '../id';
import {
	ancestors,
	baseName,
	isDescendant,
	isDirectChild,
	joinPath,
	naturalCompare,
	parentPath
} from '../paths';
import { getSort } from '../settings';
import {
	BookmarkType,
	ItemType,
	type Bookmark,
	type Chapter,
	type ExternalResource,
	type LibraryItem,
	type SortPreference,
	type SyncableItem
} from '../types';

type Listener = () => void;
const listeners = new Set<Listener>();
export function onLibraryChange(l: Listener): () => void {
	listeners.add(l);
	return () => listeners.delete(l);
}
function notify() {
	for (const l of listeners) l();
}

type ArtworkListener = (uuid: string) => void;
const artworkListeners = new Set<ArtworkListener>();
/** Fires when a specific item's artwork blob changes. */
export function onArtworkChange(l: ArtworkListener): () => void {
	artworkListeners.add(l);
	return () => artworkListeners.delete(l);
}
function notifyArtwork(uuid: string) {
	for (const l of artworkListeners) l(uuid);
}

// ---------- reads ----------

export async function getItem(uuid: string): Promise<LibraryItem | undefined> {
	return (await getStore()).get<LibraryItem>('library_items', uuid);
}

export async function getItemByPath(relativePath: string): Promise<LibraryItem | undefined> {
	return (await getStore()).getOneByIndex<LibraryItem>(
		'library_items',
		'relativePath',
		relativePath
	);
}

export async function allItems(): Promise<LibraryItem[]> {
	return (await getStore()).getAll<LibraryItem>('library_items');
}

export async function childrenOf(folderPath: string): Promise<LibraryItem[]> {
	const all = await allItems();
	return all.filter((i) => isDirectChild(folderPath, i.relativePath));
}

export async function descendantsOf(folderPath: string): Promise<LibraryItem[]> {
	const all = await allItems();
	return all.filter(
		(i) => i.relativePath !== folderPath && isDescendant(folderPath, i.relativePath)
	);
}

export async function chaptersOf(bookUuid: string): Promise<Chapter[]> {
	const rows = await (await getStore()).getByIndex<Chapter>('chapters', 'bookUuid', bookUuid);
	return rows.sort((a, b) => a.index - b.index);
}

export async function bookmarksOf(bookUuid: string): Promise<Bookmark[]> {
	const rows = await (await getStore()).getByIndex<Bookmark>('bookmarks', 'bookUuid', bookUuid);
	return rows
		.filter((b) => b.active && b.type === BookmarkType.USER)
		.sort((a, b) => a.time - b.time);
}

/**
 * Earlier versions saved a hidden marker on every play, skip and sleep stop.
 * Nothing used them and they were never synced; this removes them, once.
 */
export async function purgeAutomaticMarkers(): Promise<void> {
	if (await kvGet<boolean>('markers_purged')) return;
	const store = await getStore();
	const rows = await store.getAll<Bookmark>('bookmarks');
	for (const b of rows) if (b.type !== BookmarkType.USER) await store.delete('bookmarks', b.id);
	await kvSet('markers_purged', true);
	notify();
}
export async function getArtwork(uuid: string): Promise<Blob | null> {
	return (await getStore()).getBlob(uuid);
}

export async function search(query: string): Promise<LibraryItem[]> {
	const q = query.trim().toLowerCase();
	if (!q) return [];
	const all = await allItems();
	return all
		.filter((i) => i.type !== ItemType.FOLDER)
		.filter((i) => i.title.toLowerCase().includes(q) || (i.author ?? '').toLowerCase().includes(q))
		.sort((a, b) => (b.lastPlayDate ?? 0) - (a.lastPlayDate ?? 0));
}

/** Unfinished books and bound books ordered by most recent play. */
export async function recents(limit = 50): Promise<LibraryItem[]> {
	const all = await allItems();
	return all
		.filter((i) => i.type !== ItemType.FOLDER && i.lastPlayDate)
		.sort((a, b) => (b.lastPlayDate ?? 0) - (a.lastPlayDate ?? 0))
		.slice(0, limit);
}

export function sortItems(items: LibraryItem[], pref: SortPreference): LibraryItem[] {
	const out = [...items];
	// Items that tie (books from several devices often share an orderRank) fall
	// back to their path, so the order never depends on how rows were stored.
	const byPath = (a: LibraryItem, b: LibraryItem) => naturalCompare(a.relativePath, b.relativePath);
	switch (pref.sort) {
		case 'metadataTitle':
			out.sort((a, b) => naturalCompare(a.title, b.title) || byPath(a, b));
			break;
		case 'fileName':
			out.sort(
				(a, b) =>
					naturalCompare(
						a.originalFileName ?? a.relativePath,
						b.originalFileName ?? b.relativePath
					) || byPath(a, b)
			);
			break;
		case 'mostRecent':
			out.sort((a, b) => (b.lastPlayDate ?? 0) - (a.lastPlayDate ?? 0) || byPath(a, b));
			break;
		default:
			out.sort((a, b) => a.orderRank - b.orderRank || byPath(a, b));
	}
	return pref.reversed ? out.reverse() : out;
}

export async function sortedChildren(folder: LibraryItem | null): Promise<LibraryItem[]> {
	const items = await childrenOf(folder?.relativePath ?? '');
	return sortItems(items, getSort(folder?.uuid ?? null));
}

// ---------- writes ----------

export async function putItem(item: LibraryItem): Promise<void> {
	await (await getStore()).put('library_items', item);
	notify();
}

export async function putItems(items: LibraryItem[]): Promise<void> {
	await (await getStore()).putMany('library_items', items);
	notify();
}

export async function putChapters(bookUuid: string, chapters: Chapter[]): Promise<void> {
	const store = await getStore();
	await store.deleteByIndex('chapters', 'bookUuid', bookUuid);
	await store.putMany(
		'chapters',
		chapters.map((c) => ({ ...c, bookUuid }))
	);
}

export async function putArtwork(uuid: string, blob: Blob): Promise<void> {
	await (await getStore()).putBlob(uuid, blob);
	notifyArtwork(uuid);
	notify();
}

export async function deleteArtwork(uuid: string): Promise<void> {
	await (await getStore()).deleteBlob(uuid);
	notifyArtwork(uuid);
	notify();
}

export async function putBookmark(b: Bookmark): Promise<void> {
	await (await getStore()).put('bookmarks', b);
	notify();
}

/**
 * Bookmarks the server has for a book, merged as iOS does: matched by the
 * second they point at, a new one is added and a changed note is taken.
 * Nothing is removed here, and one deleted locally whose delete hasn't gone
 * out yet stays deleted.
 */
export async function mergeRemoteBookmarks(
	bookUuid: string,
	remote: { time: number; note?: string | null }[]
): Promise<void> {
	const store = await getStore();
	const rows = (await store.getByIndex<Bookmark>('bookmarks', 'bookUuid', bookUuid)).filter(
		(b) => b.type === BookmarkType.USER
	);
	let changed = false;
	for (const r of remote) {
		const time = Math.floor(r.time);
		const note = r.note || null;
		const local = rows.find((b) => Math.floor(b.time) === time);
		if (local) {
			if (!local.active || (local.note || null) === note) continue;
			await store.put('bookmarks', { ...local, note });
		} else {
			const added: Bookmark = {
				id: uuid(),
				bookUuid,
				time,
				note,
				type: BookmarkType.USER,
				active: true
			};
			rows.push(added);
			await store.put('bookmarks', added);
		}
		changed = true;
	}
	if (changed) notify();
}

export async function nextOrderRank(folderPath: string): Promise<number> {
	const siblings = await childrenOf(folderPath);
	return siblings.reduce((m, s) => Math.max(m, s.orderRank), -1) + 1;
}

/** Delete an item and, for containers, everything under it. Returns the removed items. */
export async function deleteItemDeep(uuid: string): Promise<LibraryItem[]> {
	const store = await getStore();
	const item = await store.get<LibraryItem>('library_items', uuid);
	if (!item) return [];
	const victims =
		item.type === ItemType.BOOK ? [item] : [item, ...(await descendantsOf(item.relativePath))];
	for (const v of victims) {
		await store.delete('library_items', v.uuid);
		await store.deleteBlob(v.uuid);
		await store.deleteByIndex('chapters', 'bookUuid', v.uuid);
		await store.deleteByIndex('bookmarks', 'bookUuid', v.uuid);
		await store.deleteByIndex('external_resources', 'libraryItemUuid', v.uuid);
	}
	await rollupPath(parentPath(item.relativePath));
	notify();
	return victims;
}

/** Shallow delete: remove the folder row, move its children to the root. */
export async function deleteFolderShallow(
	uuid: string
): Promise<{ folder: LibraryItem; moved: LibraryItem[] } | null> {
	const store = await getStore();
	const folder = await store.get<LibraryItem>('library_items', uuid);
	if (!folder || folder.type === ItemType.BOOK) return null;
	const kids = await descendantsOf(folder.relativePath);
	const moved: LibraryItem[] = kids.map((k) => ({
		...k,
		relativePath: k.relativePath.slice(folder.relativePath.length + 1),
		parentFolderUuid: null
	}));
	await store.delete('library_items', uuid);
	await store.putMany('library_items', moved);
	await rollupPath(parentPath(folder.relativePath));
	notify();
	return { folder, moved };
}

/** Move an item (and its subtree) under `destinationFolder` (null = root). */
export async function moveItem(
	uuid: string,
	destinationFolder: LibraryItem | null
): Promise<LibraryItem | null> {
	const store = await getStore();
	const item = await store.get<LibraryItem>('library_items', uuid);
	if (!item) return null;
	const oldParent = parentPath(item.relativePath);
	const name = item.relativePath.slice(oldParent ? oldParent.length + 1 : 0);
	const newPath = joinPath(destinationFolder?.relativePath ?? '', name);
	if (newPath === item.relativePath) return item;
	const subtree = item.type === ItemType.BOOK ? [] : await descendantsOf(item.relativePath);
	const rank = await nextOrderRank(destinationFolder?.relativePath ?? '');
	const moved: LibraryItem = {
		...item,
		relativePath: newPath,
		parentFolderUuid: destinationFolder?.uuid ?? null,
		orderRank: rank
	};
	await store.putMany('library_items', [
		moved,
		...subtree.map((s) => ({
			...s,
			relativePath: newPath + s.relativePath.slice(item.relativePath.length)
		}))
	]);
	await rollupPath(oldParent);
	await rollupPath(destinationFolder?.relativePath ?? '');
	notify();
	return moved;
}

export async function renameItem(uuid: string, newTitle: string): Promise<LibraryItem | null> {
	const store = await getStore();
	const item = await store.get<LibraryItem>('library_items', uuid);
	if (!item) return null;
	if (item.type === ItemType.BOOK) {
		const updated = { ...item, title: newTitle };
		await store.put('library_items', updated);
		// A file without embedded chapters has one synthetic chapter named after the book.
		const chapters = await chaptersOf(item.uuid);
		if (chapters.length === 1 && chapters[0].title === item.title) {
			await store.put('chapters', { ...chapters[0], title: newTitle });
		}
		notify();
		return updated;
	}
	// Folders and bound books: the path segment is the name.
	const parent = parentPath(item.relativePath);
	const newPath = joinPath(parent, newTitle);
	if (newPath !== item.relativePath && (await getItemByPath(newPath)))
		throw new Error('DUPLICATE_NAME');
	const subtree = await descendantsOf(item.relativePath);
	const updated = { ...item, title: newTitle, relativePath: newPath, originalFileName: newTitle };
	await store.putMany('library_items', [
		updated,
		...subtree.map((s) => ({
			...s,
			relativePath: newPath + s.relativePath.slice(item.relativePath.length)
		}))
	]);
	notify();
	return updated;
}

export async function reorder(folderPath: string, orderedUuids: string[]): Promise<LibraryItem[]> {
	const store = await getStore();
	const changed: LibraryItem[] = [];
	for (let i = 0; i < orderedUuids.length; i++) {
		const it = await store.get<LibraryItem>('library_items', orderedUuids[i]);
		if (it && it.orderRank !== i) changed.push({ ...it, orderRank: i });
	}
	await store.putMany('library_items', changed);
	notify();
	return changed;
}

const lengthOf = (kids: LibraryItem[]) => kids.reduce((s, k) => s + (k.duration || 0), 0);

function folderTotals(folder: LibraryItem, kids: LibraryItem[]): LibraryItem {
	const duration = lengthOf(kids);
	const currentTime = kids.reduce((s, k) => s + (k.currentTime || 0), 0);
	return {
		...folder,
		duration,
		currentTime,
		percentCompleted: duration > 0 ? Math.min(1, currentTime / duration) : 0,
		isFinished: kids.length > 0 && kids.every((k) => k.isFinished),
		author: String(kids.length),
		lastPlayDate: kids.reduce<number | null>(
			(m, k) => (k.lastPlayDate && (!m || k.lastPlayDate > m) ? k.lastPlayDate : m),
			folder.lastPlayDate
		)
	};
}

/** A count in another language stays as it is: it could be an author someone typed. */
function boundTotals(bound: LibraryItem, files: LibraryItem[]): LibraryItem {
	const typed = bound.author && !isCount(bound.author);
	return {
		...bound,
		duration: lengthOf(files),
		author: typed ? bound.author : String(files.length)
	};
}

/**
 * Folder rollup: a folder's duration and currentTime are sums of its children,
 * percent = currentTime / duration, finished = all children finished and at
 * least one child, author = child count. Walks up to the root.
 * A bound book plays as one book: its place, progress and finished flag are its
 * own, and playing it leaves its files as they were (as on iOS and Android), so
 * only its length and count come from them, once they are listed here.
 * Returns every container that changed.
 */
export async function rollupPath(folderPath: string): Promise<LibraryItem[]> {
	const changed: LibraryItem[] = [];
	let path = folderPath;
	while (path !== '') {
		const folder = await getItemByPath(path);
		if (folder) {
			const kids = await childrenOf(path);
			const bound = folder.type === ItemType.BOUND;
			if (!bound || kids.length > 0) {
				const updated = bound ? boundTotals(folder, kids) : folderTotals(folder, kids);
				await (await getStore()).put('library_items', updated);
				changed.push(updated);
			}
		}
		path = parentPath(path);
	}
	if (changed.length) notify();
	return changed;
}

export async function createFolder(
	parent: LibraryItem | null,
	name: string,
	type: ItemType.FOLDER | ItemType.BOUND = ItemType.FOLDER
): Promise<LibraryItem> {
	const parentPathStr = parent?.relativePath ?? '';
	const relativePath = joinPath(parentPathStr, name);
	if (await getItemByPath(relativePath)) throw new Error('DUPLICATE_NAME');
	const item: LibraryItem = {
		uuid: uuid(),
		title: name,
		author: '0',
		duration: 0,
		currentTime: 0,
		percentCompleted: 0,
		relativePath,
		remoteURL: null,
		artworkURL: null,
		// The iOS and Android apps store a container's name here, and iOS
		// can't decode a library listing with a null one.
		originalFileName: name,
		orderRank: await nextOrderRank(parentPathStr),
		isFinished: false,
		lastPlayDate: null,
		parentFolderUuid: parent?.uuid ?? null,
		type,
		synced: false,
		hasLocalFile: false
	};
	await putItem(item);
	return item;
}

// ---------- wire mapping ----------

/** Whether a container's author is its bare count, as this app stores it, not words from a phone. */
export const isCount = (author: string) => /^\d+$/.test(author);

const CONTAINER_DETAILS = (item: LibraryItem) => {
	const author = item.author ?? '';
	if (!isCount(author)) return author;
	return item.type === ItemType.BOUND ? `${author} Chapters` : `${author} Files`;
};

/** Full wire payload for PUT /library (create) and POST /library (update). */
export function toWire(item: LibraryItem): SyncableItem {
	return {
		uuid: item.uuid,
		title: item.title,
		details: item.type === ItemType.BOOK ? (item.author ?? '') : CONTAINER_DETAILS(item),
		relativePath: item.relativePath,
		// Rows from older builds or the server can lack it; the path segment is the name.
		originalFileName: item.originalFileName ?? baseName(item.relativePath),
		duration: item.duration,
		currentTime: item.currentTime,
		percentCompleted: Math.round(item.percentCompleted * 100 * 100) / 100,
		isFinished: item.isFinished,
		orderRank: item.orderRank,
		lastPlayDateTimestamp: item.lastPlayDate ? Math.round(item.lastPlayDate / 1000) : undefined,
		type: item.type
	};
}

/** Progress-only payload for the merged update task. */
export function toProgressWire(item: LibraryItem): SyncableItem {
	return {
		uuid: item.uuid,
		relativePath: item.relativePath,
		currentTime: item.currentTime,
		percentCompleted: Math.round(item.percentCompleted * 100 * 100) / 100,
		isFinished: item.isFinished,
		lastPlayDateTimestamp: item.lastPlayDate ? Math.round(item.lastPlayDate / 1000) : undefined
	};
}

function percentFromWire(w: SyncableItem): number {
	if (w.isFinished) return 1;
	if (w.duration && w.duration > 0 && w.currentTime !== undefined)
		return Math.min(1, Math.max(0, w.currentTime / w.duration));
	return Math.min(1, Math.max(0, (w.percentCompleted ?? 0) / 100));
}

/**
 * A container's details as the apps store them: "4 Files" or "4 Chapters" is kept
 * as the count, and shown in this app's language. Anything else is kept as it is:
 * an iPhone's count in its own language ("4 plików"), or the author someone typed
 * for a bound book.
 */
function containerAuthor(details: string | undefined): string | null {
	const m = /^(\d+)\s+(Files?|Chapters?)$/i.exec(details ?? '');
	return m ? m[1] : details || null;
}

/**
 * Merge a server item into the local row. Remote fields overwrite local ones,
 * except a null server artwork keeps local artwork and a null lastPlayDate
 * keeps local. A server uuid that differs from the local one for the same
 * path wins and the row is repointed (chapters, bookmarks and tasks follow).
 */
export function mergeFromWire(
	local: LibraryItem | undefined,
	w: SyncableItem
): { item: LibraryItem; uuidChanged: string | null; needsUuid: boolean } {
	const type = (w.type ?? local?.type ?? ItemType.BOOK) as ItemType;
	const serverUuid = w.uuid && w.uuid.length > 0 ? w.uuid : null;
	const id = serverUuid ?? local?.uuid ?? uuid();
	const uuidChanged = local && serverUuid && serverUuid !== local.uuid ? local.uuid : null;
	const author =
		type === ItemType.BOOK
			? (w.details ?? local?.author ?? null)
			: (containerAuthor(w.details) ?? local?.author ?? null);
	const item: LibraryItem = {
		uuid: id,
		title: w.title ?? local?.title ?? w.relativePath,
		author,
		duration: w.duration ?? local?.duration ?? 0,
		currentTime: w.currentTime ?? local?.currentTime ?? 0,
		percentCompleted: percentFromWire({ ...w, duration: w.duration ?? local?.duration }),
		relativePath: w.relativePath,
		remoteURL: w.url ?? local?.remoteURL ?? null,
		artworkURL: w.thumbnail ?? local?.artworkURL ?? null,
		originalFileName: w.originalFileName ?? local?.originalFileName ?? null,
		orderRank: w.orderRank ?? local?.orderRank ?? 0,
		isFinished: w.isFinished ?? local?.isFinished ?? false,
		lastPlayDate: w.lastPlayDateTimestamp
			? Math.round(w.lastPlayDateTimestamp * 1000)
			: (local?.lastPlayDate ?? null),
		parentFolderUuid: local?.parentFolderUuid ?? null,
		type,
		synced: w.synced ?? local?.synced ?? true,
		hasLocalFile: local?.hasLocalFile ?? false
	};
	return { item, uuidChanged, needsUuid: !serverUuid };
}

/** Repoint chapters, bookmarks, artwork and the item row from an old uuid to the server's. */
export async function repointUuid(oldUuid: string, newUuid: string): Promise<void> {
	const store = await getStore();
	const old = await store.get<LibraryItem>('library_items', oldUuid);
	if (old) {
		await store.delete('library_items', oldUuid);
		await store.put('library_items', { ...old, uuid: newUuid });
	}
	const chapters = await store.getByIndex<Chapter>('chapters', 'bookUuid', oldUuid);
	await store.putMany(
		'chapters',
		chapters.map((c) => ({ ...c, bookUuid: newUuid }))
	);
	const bookmarks = await store.getByIndex<Bookmark>('bookmarks', 'bookUuid', oldUuid);
	await store.putMany(
		'bookmarks',
		bookmarks.map((b) => ({ ...b, bookUuid: newUuid }))
	);
	const links = await store.getByIndex<ExternalResource>(
		'external_resources',
		'libraryItemUuid',
		oldUuid
	);
	for (const l of links) {
		await store.delete('external_resources', l.id);
		await store.put('external_resources', {
			...l,
			id: `${newUuid}:${l.providerName}`,
			libraryItemUuid: newUuid
		});
	}
	const art = await store.getBlob(oldUuid);
	if (art) {
		await store.deleteBlob(oldUuid);
		await store.putBlob(newUuid, art);
		notifyArtwork(newUuid);
	}
	notify();
}

export { ancestors };
