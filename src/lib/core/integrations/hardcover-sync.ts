/**
 * Hardcover behaviour, ported from Android (HardcoverProcessor,
 * RoomLibraryRepository.updateItemProgress, LibraryViewModel.saveHardcoverLink)
 * and extended to several Hardcover accounts:
 *
 * - A book links to one Hardcover book (book ids are the same for every
 *   account), synced to the BookPlayer API like on mobile.
 * - Status changes go to every connected account, each with its own
 *   threshold and Want to Read choice, and each sent once per account.
 * - Hardcover work runs in its own queue, with or without a BookPlayer
 *   account.
 */
import { getStore, kvGet, kvSet } from '../db';
import { enqueue } from '../sync/outbox';
import { loadAccount } from '../auth/session';
import { can } from '../auth/tier';
import * as repo from '../library/repository';
import { appFetch } from '../net';
import { ItemType, Tier, type LibraryItem, type SyncTask } from '../types';
import { getConnection, connectionToken, hardcoverAccounts } from './connections';
import { HardcoverStatus, buildSearchString, hardcover, type HardcoverBook } from './hardcover';
import { deleteResource, getResource, saveResource } from './external';

export const HARDCOVER = 'hardcover';

type Mark = 'reading' | 'read';
const markKey = (connectionId: string, itemUuid: string) =>
	`hardcover_mark:${connectionId}:${itemUuid}`;

async function queueStatus(itemUuid: string, connectionId: string, status: number): Promise<void> {
	await enqueue(
		'hardcover_update_status',
		{ itemUuid, connectionId, status },
		`hardcover_status:${itemUuid}:${status}:${connectionId}`
	);
}

/** Queue a match for a newly imported book when any account has auto-match on. */
export async function queueAutoMatch(item: LibraryItem): Promise<void> {
	if (item.type === ItemType.FOLDER) return;
	const accounts = await hardcoverAccounts();
	if (!accounts.some((a) => a.options.autoMatch)) return;
	await enqueue('hardcover_auto_match', { itemUuid: item.uuid }, `hardcover_match:${item.uuid}`);
}

/**
 * After progress is saved: a finished book becomes Read, one past an
 * account's threshold becomes Currently Reading. Each fires once per account.
 */
export async function onProgressSaved(item: LibraryItem): Promise<void> {
	if (!(await getResource(item.uuid, HARDCOVER))) return;
	for (const { connection, options } of await hardcoverAccounts()) {
		const key = markKey(connection.id, item.uuid);
		const mark = await kvGet<Mark>(key);
		if (item.isFinished) {
			if (mark === 'read') continue;
			await kvSet(key, 'read');
			await queueStatus(item.uuid, connection.id, HardcoverStatus.READ);
		} else if (item.percentCompleted >= options.readingThreshold && !mark) {
			await kvSet(key, 'reading');
			await queueStatus(item.uuid, connection.id, HardcoverStatus.CURRENTLY_READING);
		}
	}
}

/** Use the cover as artwork when the item has none. Best effort. */
async function adoptCover(item: LibraryItem, book: HardcoverBook): Promise<void> {
	const url = book.image?.url;
	if (!url || item.artworkURL || (await repo.getArtwork(item.uuid))) return;
	try {
		const res = await appFetch(url);
		if (!res.ok) return;
		const blob = await res.blob();
		if (!blob.type.startsWith('image/')) return;
		await repo.putArtwork(item.uuid, blob);
		if (can.upload((await loadAccount())?.tier ?? Tier.FREE))
			await enqueue('upload_artwork', { uuid: item.uuid }, `upload_artwork:${item.uuid}`);
	} catch (err) {
		console.warn('Could not fetch the Hardcover cover', err);
	}
}

async function forgetMarks(itemUuid: string): Promise<void> {
	const store = await getStore();
	for (const row of await store.getAll<{ key: string }>('kv'))
		if (row.key.startsWith('hardcover_mark:') && row.key.endsWith(`:${itemUuid}`))
			await store.delete('kv', row.key);
}

/** Link a book by hand, then put it on Want to Read for accounts that want that. */
export async function linkHardcoverBook(item: LibraryItem, book: HardcoverBook): Promise<void> {
	const existing = await getResource(item.uuid, HARDCOVER);
	if (existing?.providerId === book.id) return;
	await forgetMarks(item.uuid);
	await saveResource({
		libraryItemUuid: item.uuid,
		providerName: HARDCOVER,
		providerId: book.id,
		syncStatus: 'synced'
	});
	await adoptCover(item, book);
	for (const { connection, options } of await hardcoverAccounts())
		if (options.autoAddWantToRead)
			await queueStatus(item.uuid, connection.id, HardcoverStatus.WANT_TO_READ);
}

export async function unlinkHardcoverBook(itemUuid: string): Promise<void> {
	await deleteResource(itemUuid, HARDCOVER);
	await forgetMarks(itemUuid);
}

/** The linked Hardcover book, looked up with any connected account. */
export async function linkedHardcoverBook(itemUuid: string): Promise<HardcoverBook | null> {
	const r = await getResource(itemUuid, HARDCOVER);
	if (!r) return null;
	const [account] = await hardcoverAccounts();
	if (!account)
		return { id: r.providerId, title: `#${r.providerId}`, image: null, contributions: null };
	return hardcover.book(account.token, r.providerId);
}

// ---------- task handlers ----------

/** A network failure retries; anything Hardcover answers is final, like iOS and Android. */
function finalUnlessOffline(err: unknown, what: string): void {
	if (err instanceof TypeError) throw err;
	console.warn(`[hardcover] ${what} failed`, err);
}

export async function runHardcoverTask(task: SyncTask): Promise<void> {
	const p = task.payload as { itemUuid?: string; connectionId?: string; status?: number };
	if (!p.itemUuid) return;
	if (task.jobType === 'hardcover_update_status') {
		const resource = await getResource(p.itemUuid, HARDCOVER);
		const connection = p.connectionId ? await getConnection(p.connectionId) : undefined;
		const token = connection ? await connectionToken(connection) : null;
		if (!resource || !token || !p.status) return;
		try {
			await hardcover.setStatus(token, resource.providerId, Number(p.status));
		} catch (err) {
			finalUnlessOffline(err, 'status update');
		}
		return;
	}
	if (task.jobType === 'hardcover_auto_match') {
		const item = await repo.getItem(p.itemUuid);
		if (!item || (await getResource(item.uuid, HARDCOVER))) return;
		const accounts = await hardcoverAccounts();
		const matcher = accounts.find((a) => a.options.autoMatch);
		if (!matcher) return;
		let first: HardcoverBook | undefined;
		try {
			const author = item.type === ItemType.BOOK ? (item.author ?? '') : '';
			first = (await hardcover.search(matcher.token, buildSearchString(item.title, author)))[0];
		} catch (err) {
			finalUnlessOffline(err, 'auto-match');
			return;
		}
		if (!first) return;
		const wantToRead = accounts.filter((a) => a.options.autoAddWantToRead);
		await saveResource({
			libraryItemUuid: item.uuid,
			providerName: HARDCOVER,
			providerId: first.id,
			syncStatus: wantToRead.length ? 'library' : 'synced'
		});
		await adoptCover(item, first);
		for (const a of wantToRead)
			await queueStatus(item.uuid, a.connection.id, HardcoverStatus.WANT_TO_READ);
	}
}
