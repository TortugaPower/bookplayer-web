/**
 * Library side of Jellyfin and Audiobookshelf, ported from Android
 * (VirtualImportManager, ImportManager.startDownload, ExternalUpdateProcessor):
 *
 * - Stream: a book at the library root with no local file and a `stream`
 *   link (provider, item id, host id). Needs Lite or Pro, like Android.
 * - Download: the file is fetched with the server's headers and imported like
 *   a picked file, with a `synced` link.
 * - Progress made in BookPlayer is pushed to the server (`external_update`),
 *   without needing a BookPlayer account.
 */
import { getStore } from '../db';
import { uuid } from '../id';
import { loadAccount } from '../auth/session';
import { can } from '../auth/tier';
import { enqueue } from '../sync/outbox';
import { queueUploadMetadata } from '../sync/engine';
import * as repo from '../library/repository';
import { importFiles } from '../library/import';
import { syntheticChapter } from '../library/metadata';
import { appFetch } from '../net';
import { isAudioFile } from '../paths';
import { ItemType, Tier, type ExternalResource, type LibraryItem, type SyncTask } from '../types';
import { saveResource, resourcesOf } from './external';
import { queueAutoMatch } from './hardcover-sync';
import {
	SessionExpiredError,
	ServerHttpError,
	UnreachableError,
	clientFor,
	type ServerBook
} from './media-servers';
import type { Connection } from './connections';
import { hostIdFor, isServerKind, markExpired, serverAuth, serverForResource } from './servers';

/** Every server-backed link, by `<provider>:<providerId>`, to mark books already in the library. */
export async function linkedServerItems(): Promise<Set<string>> {
	const rows = await (await getStore()).getAll<ExternalResource>('external_resources');
	return new Set(
		rows.filter((r) => isServerKind(r.providerName)).map((r) => `${r.providerName}:${r.providerId}`)
	);
}

async function findLinked(provider: string, providerId: string) {
	const rows = await (await getStore()).getAll<ExternalResource>('external_resources');
	return rows.find((r) => r.providerName === provider && r.providerId === providerId);
}

/** Android's sanitizeFilename: no path separators or reserved characters. */
function safeFileName(name: string): string {
	const cleaned = [...name]
		.map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? ' ' : ch))
		.join('')
		.replace(/\s+/g, ' ')
		.trim();
	return cleaned || 'Untitled';
}

async function fetchCover(c: Connection, book: ServerBook): Promise<Blob | null> {
	if (!book.coverUrl) return null;
	try {
		const auth = await serverAuth(c);
		const res = await appFetch(book.coverUrl, { headers: auth.headers });
		if (!res.ok) return null;
		const blob = await res.blob();
		return blob.type.startsWith('image/') ? blob : null;
	} catch {
		return null;
	}
}

export interface ServerImportResult {
	added: LibraryItem[];
	/** Already linked to an item in the library. */
	skipped: number;
	/** No audio file on the server for these. */
	noAudio: number;
	failed: string[];
}

export class StreamTierError extends Error {
	constructor() {
		super('STREAM_TIER');
	}
}

/** Add server books to the library as streamed books. */
export async function streamBooks(c: Connection, books: ServerBook[]): Promise<ServerImportResult> {
	if (!can.streamCloud((await loadAccount())?.tier ?? Tier.FREE)) throw new StreamTierError();
	if (!isServerKind(c.kind)) throw new Error('Not a media server');
	const client = clientFor(c.kind);
	const auth = await serverAuth(c);
	const result: ServerImportResult = { added: [], skipped: 0, noAudio: 0, failed: [] };
	const fresh: ServerBook[] = [];
	for (const b of books) {
		if (await findLinked(c.kind, b.id)) result.skipped++;
		else fresh.push(b);
	}
	if (!fresh.length) return result;
	const exts = await client.extensions(
		auth,
		fresh.map((b) => b.id)
	);
	for (const b of fresh) {
		const ext = exts[b.id];
		if (!ext) {
			result.noAudio++;
			continue;
		}
		try {
			const id = uuid();
			let fileName = safeFileName(`${b.title}.${ext}`);
			const clash = await repo.getItemByPath(fileName);
			if (clash) fileName = safeFileName(`${b.title}-${id.slice(0, 8)}.${ext}`);
			const item: LibraryItem = {
				uuid: id,
				title: b.title || fileName,
				author: b.author,
				duration: b.duration,
				currentTime: 0,
				percentCompleted: 0,
				relativePath: fileName,
				remoteURL: null,
				artworkURL: null,
				originalFileName: fileName,
				orderRank: await repo.nextOrderRank(''),
				isFinished: false,
				lastPlayDate: null,
				parentFolderUuid: null,
				type: ItemType.BOOK,
				synced: false,
				hasLocalFile: false
			};
			await repo.putItem(item);
			await repo.putChapters(id, [syntheticChapter(id, item.title, item.duration)]);
			const cover = await fetchCover(c, b);
			if (cover) await repo.putArtwork(id, cover);
			// Registered first: the server silently drops a link to a book it doesn't have.
			await queueUploadMetadata(item, { withArtwork: !!cover });
			await saveResource({
				libraryItemUuid: id,
				providerName: c.kind,
				providerId: b.id,
				syncStatus: 'stream',
				hostId: hostIdFor(c)
			});
			await queueAutoMatch(item);
			result.added.push(item);
		} catch (err) {
			console.warn('Stream import failed for', b.title, err);
			result.failed.push(b.title);
		}
	}
	return result;
}

/** Thrown when the server sends a zip: a book made of several files. */
export class MultiFileError extends Error {
	constructor() {
		super('MULTI_FILE');
	}
}

/** Download server books and import them as local files. */
export async function downloadBooks(
	c: Connection,
	books: ServerBook[],
	onProgress?: (done: number, total: number) => void
): Promise<ServerImportResult> {
	if (!isServerKind(c.kind)) throw new Error('Not a media server');
	const client = clientFor(c.kind);
	const auth = await serverAuth(c);
	const result: ServerImportResult = { added: [], skipped: 0, noAudio: 0, failed: [] };
	const exts = await client.extensions(
		auth,
		books.map((b) => b.id)
	);
	for (let i = 0; i < books.length; i++) {
		const b = books[i];
		onProgress?.(i, books.length);
		const ext = exts[b.id] ?? b.fileName?.split('.').pop()?.toLowerCase();
		if (!ext) {
			result.noAudio++;
			continue;
		}
		const name = safeFileName(`${b.title}.${ext}`);
		if (await repo.getItemByPath(name)) {
			result.skipped++;
			continue;
		}
		try {
			const req = client.downloadRequest(auth, b.id);
			let res: Response;
			try {
				res = await appFetch(req.url, { headers: req.headers });
			} catch {
				throw new UnreachableError(auth.url);
			}
			if (res.status === 401 || res.status === 403) throw new SessionExpiredError();
			if (!res.ok) throw new ServerHttpError(res.status, `HTTP ${res.status}`);
			const blob = await res.blob();
			const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
			if (/zip/i.test(blob.type) || (head[0] === 0x50 && head[1] === 0x4b))
				throw new MultiFileError();
			if (!isAudioFile(name)) {
				result.noAudio++;
				continue;
			}
			const file = new File([blob], name, { type: blob.type });
			const imported = await importFiles([file], null, { kind: 'here' });
			for (const item of imported.imported) {
				await saveResource({
					libraryItemUuid: item.uuid,
					providerName: c.kind,
					providerId: b.id,
					syncStatus: 'synced',
					hostId: hostIdFor(c)
				});
				result.added.push(item);
			}
			result.skipped += imported.duplicates.length;
		} catch (err) {
			if (err instanceof SessionExpiredError) {
				await markExpired(c.id);
				throw err;
			}
			if (err instanceof MultiFileError) result.failed.push(`${b.title} (several files)`);
			else result.failed.push(b.title);
			console.warn('Download failed for', b.title, err);
		}
	}
	onProgress?.(books.length, books.length);
	return result;
}

// ---------- playback ----------

export type StreamSource =
	{ kind: 'url'; url: string } | { kind: 'missing'; provider: string } | { kind: 'none' };

/** Where a book without a local file streams from, when it is a server book. */
export async function streamSourceFor(item: LibraryItem): Promise<StreamSource> {
	const link = (await resourcesOf(item.uuid)).find(
		(r) =>
			isServerKind(r.providerName) && (r.syncStatus === 'stream' || r.syncStatus === 'downloaded')
	);
	if (!link) return { kind: 'none' };
	const server = await serverForResource(link);
	if (!server || !isServerKind(server.kind))
		return { kind: 'missing', provider: link.providerName };
	const auth = await serverAuth(server);
	if (!auth.token) return { kind: 'missing', provider: link.providerName };
	return { kind: 'url', url: clientFor(server.kind).mediaUrl(auth, link.providerId) };
}

/** True when the book is a server book (streamed or downloaded from one). */
export async function hasServerLink(itemUuid: string): Promise<boolean> {
	return (await resourcesOf(itemUuid)).some((r) => isServerKind(r.providerName));
}

// ---------- progress back to the server ----------

/** Queue the book's progress for each server it came from. Last write wins per book. */
export async function onServerProgress(item: LibraryItem): Promise<void> {
	for (const r of await resourcesOf(item.uuid)) {
		if (!isServerKind(r.providerName)) continue;
		await enqueue(
			'external_update',
			{
				uuid: item.uuid,
				providerName: r.providerName,
				providerId: r.providerId,
				hostId: r.hostId,
				currentTime: item.currentTime,
				percentCompleted: item.isFinished ? 1 : item.percentCompleted,
				isFinished: item.isFinished,
				lastPlayDate: item.lastPlayDate
			},
			`external_update:${item.uuid}_${r.providerId}`
		);
	}
}

export async function runServerTask(task: SyncTask): Promise<void> {
	const p = task.payload as {
		providerName?: string;
		providerId?: string;
		hostId?: string | null;
		currentTime?: number;
		percentCompleted?: number;
		isFinished?: boolean;
		lastPlayDate?: number | null;
	};
	if (!p.providerName || !p.providerId || !isServerKind(p.providerName)) return;
	const server = await serverForResource({
		id: '',
		libraryItemUuid: '',
		providerName: p.providerName,
		providerId: p.providerId,
		syncStatus: 'stream',
		lastSyncedAt: null,
		processedFile: false,
		hostId: p.hostId ?? null
	});
	if (!server || !isServerKind(server.kind)) return;
	try {
		await clientFor(server.kind).reportProgress(await serverAuth(server), p.providerId, {
			currentTime: p.currentTime ?? 0,
			percentCompleted: p.percentCompleted ?? 0,
			isFinished: !!p.isFinished,
			lastPlayDate: p.lastPlayDate ?? null
		});
	} catch (err) {
		// Unreachable retries; anything the server refuses is final, like Android.
		if (err instanceof UnreachableError) throw err;
		if (err instanceof SessionExpiredError) await markExpired(server.id);
		else if (err instanceof ServerHttpError && ![400, 404].includes(err.status)) throw err;
	}
}
