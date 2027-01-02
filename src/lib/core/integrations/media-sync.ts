/**
 * Library side of Jellyfin and Audiobookshelf, ported from Android
 * (VirtualImportManager, ImportManager.startDownload, ExternalUpdateProcessor):
 *
 * - Stream: a book at the library root with no local file and a `stream`
 *   link (provider, item id, host id). Needs Lite or Pro, like Android.
 * - Download: the file is fetched with the server's headers straight into
 *   storage and imported like a picked file, with a `synced` link.
 * - An Audiobookshelf item made of several files becomes a volume: a bound
 *   folder holding the link, with one book per file. Each file is asked for
 *   separately (`api/items/<id>/file/<ino>`); the item download is a zip.
 * - Progress made in BookPlayer is pushed to the server (`external_update`),
 *   without needing a BookPlayer account.
 */
import { getStore } from '../db';
import { uuid } from '../id';
import { loadAccount } from '../auth/session';
import { can } from '../auth/tier';
import { enqueue } from '../sync/outbox';
import { queueDelete, queueUploadMetadata } from '../sync/engine';
import * as repo from '../library/repository';
import { importStored } from '../library/import';
import { audioDelete } from '../library/audio';
import { syntheticChapter } from '../library/metadata';
import { appFetch } from '../net';
import { isAudioFile, parentPath } from '../paths';
import { getFiles, type FileStore, type NativeDownload } from '../storage/files';
import { ItemType, Tier, type ExternalResource, type LibraryItem, type SyncTask } from '../types';
import { saveResource, resourcesOf } from './external';
import { queueAutoMatch } from './hardcover-sync';
import {
	SessionExpiredError,
	ServerHttpError,
	UnreachableError,
	clientFor,
	type ServerAuth,
	type ServerBook,
	type ServerKind,
	type StreamFile
} from './media-servers';
import { sanitize, splitExtension, volumeChildFileNames } from './media-names';
import type { Connection } from './connections';
import {
	hostIdFor,
	isServerKind,
	markExpired,
	serverAuth,
	serversForResource,
	serverHeaders
} from './servers';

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
		const res = await appFetch(book.coverUrl, { headers: await serverHeaders(c) });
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

/** A new library row with nothing played yet. */
function newItem(
	fields: Partial<LibraryItem> & Pick<LibraryItem, 'uuid' | 'title' | 'relativePath' | 'type'>
): LibraryItem {
	return {
		author: null,
		duration: 0,
		currentTime: 0,
		percentCompleted: 0,
		remoteURL: null,
		artworkURL: null,
		originalFileName: null,
		orderRank: 0,
		isFinished: false,
		lastPlayDate: null,
		parentFolderUuid: null,
		synced: false,
		hasLocalFile: false,
		...fields
	};
}

/**
 * A server item made of several audio files, as a volume (iOS createExternalVolume,
 * Android importStreamVolume): a bound folder named after the title, holding the
 * server link, with one book per file in the server's order, named by
 * volumeChildFileNames. Rows only; the caller registers them.
 */
async function buildVolume(
	b: ServerBook,
	files: StreamFile[]
): Promise<{ volume: LibraryItem; books: LibraryItem[] }> {
	const id = uuid();
	const folderName = sanitize(b.title || 'Untitled');
	// Its path is its books' parent; another item may already own it.
	const name = (await repo.getItemByPath(folderName))
		? `${folderName}-${id.slice(0, 8)}`
		: folderName;
	const volume = newItem({
		uuid: id,
		title: b.title || name,
		// A volume's author is its file count, as every container's.
		author: String(files.length),
		duration: files.reduce((sum, f) => sum + f.duration, 0),
		relativePath: name,
		originalFileName: name,
		orderRank: await repo.nextOrderRank(''),
		type: ItemType.BOUND
	});
	const names = volumeChildFileNames(files.map((f) => f.name));
	const books = files.map((f, i) =>
		newItem({
			uuid: uuid(),
			title: splitExtension(names[i]).stem,
			author: b.author,
			duration: f.duration,
			relativePath: `${name}/${names[i]}`,
			originalFileName: names[i],
			orderRank: i,
			parentFolderUuid: id,
			type: ItemType.BOOK
		})
	);
	return { volume, books };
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
	const info = await client.importInfo(
		auth,
		fresh.map((b) => b.id)
	);
	for (const b of fresh) {
		const found = info[b.id];
		if (!found) {
			result.noAudio++;
			continue;
		}
		try {
			const cover = await fetchCover(c, b);
			let item: LibraryItem;
			if (found.files.length > 1) {
				const { volume, books: parts } = await buildVolume(b, found.files);
				await repo.putItem(volume);
				for (const part of parts) {
					await repo.putItem(part);
					await repo.putChapters(part.uuid, [
						syntheticChapter(part.uuid, part.title, part.duration)
					]);
				}
				if (cover) await repo.putArtwork(volume.uuid, cover);
				// Parent first: the server files the books under the volume's path.
				await queueUploadMetadata(volume, { withArtwork: !!cover });
				for (const part of parts) await queueUploadMetadata(part);
				item = volume;
			} else {
				const id = uuid();
				let fileName = safeFileName(`${b.title}.${found.ext}`);
				const clash = await repo.getItemByPath(fileName);
				if (clash) fileName = safeFileName(`${b.title}-${id.slice(0, 8)}.${found.ext}`);
				item = newItem({
					uuid: id,
					title: b.title || fileName,
					author: b.author,
					duration: b.duration,
					relativePath: fileName,
					originalFileName: fileName,
					orderRank: await repo.nextOrderRank(''),
					type: ItemType.BOOK
				});
				await repo.putItem(item);
				await repo.putChapters(id, [syntheticChapter(id, item.title, item.duration)]);
				if (cover) await repo.putArtwork(id, cover);
				// Registered first: the server silently drops a link to a book it doesn't have.
				await queueUploadMetadata(item, { withArtwork: !!cover });
			}
			await saveResource({
				libraryItemUuid: item.uuid,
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

/** Thrown when the server sends a zip instead of an audio file. */
export class MultiFileError extends Error {
	constructor() {
		super('MULTI_FILE');
	}
}

const isZip = (head: Uint8Array) => head[0] === 0x50 && head[1] === 0x4b;

/**
 * Fetch a file straight into storage under a new key, a chunk at a time, so
 * a book of several gigabytes is never held in memory. Throws, leaving
 * nothing behind, when the server refuses or sends a zip.
 */
async function downloadToStore(req: {
	url: string;
	headers: Record<string, string>;
}): Promise<string> {
	const files = await getFiles();
	if (files.downloadInto) return downloadNatively(files, req);
	let res: Response;
	try {
		res = await appFetch(req.url, { headers: req.headers });
	} catch {
		throw new UnreachableError(req.url);
	}
	if (res.status === 401) throw new SessionExpiredError();
	if (!res.ok) throw new ServerHttpError(res.status, `HTTP ${res.status}`);
	if (!res.body || /zip/i.test(res.headers.get('content-type') ?? '')) {
		await res.body?.cancel().catch(() => {});
		if (!res.body) throw new ServerHttpError(res.status, 'Empty response');
		throw new MultiFileError();
	}
	const head = new Uint8Array(4);
	let seen = 0;
	const watch = new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) {
			if (seen < head.length) head.set(chunk.subarray(0, head.length - seen), seen);
			seen += chunk.byteLength;
			controller.enqueue(chunk);
		}
	});
	const key = `downloads/${uuid()}`;
	try {
		await files.writeStream(key, res.body.pipeThrough(watch));
		if (isZip(head)) throw new MultiFileError();
	} catch (err) {
		await files.delete(key).catch(() => {});
		throw err;
	}
	return key;
}

/** The desktop's downloadToStore: the same answers, the bytes written natively. */
async function downloadNatively(
	files: FileStore,
	req: { url: string; headers: Record<string, string> }
): Promise<string> {
	const key = `downloads/${uuid()}`;
	let r: NativeDownload;
	try {
		r = await files.downloadInto!(key, req.url, req.headers);
	} catch (err) {
		console.warn('Download failed', err);
		const message = String(err);
		// This device's own failure (a full disk, a failed write): said as it is,
		// not as the server being unreachable.
		if (message.startsWith('io: ')) throw new Error(message.slice(4), { cause: err });
		throw new UnreachableError(req.url, message);
	}
	if (r.status === 401) throw new SessionExpiredError();
	if (r.status < 200 || r.status >= 300) throw new ServerHttpError(r.status, `HTTP ${r.status}`);
	if (/zip/i.test(r.contentType ?? '')) throw new MultiFileError();
	if (r.written === 0 || isZip(r.head)) {
		await files.delete(key).catch(() => {});
		if (r.written === 0) throw new ServerHttpError(r.status, 'Empty response');
		throw new MultiFileError();
	}
	return key;
}

/** Remove a volume that didn't import whole, here and on the server, with its files. */
async function undoVolume(volume: LibraryItem): Promise<void> {
	const victims = await repo.deleteItemDeep(volume.uuid);
	for (const v of victims) if (v.type === ItemType.BOOK) await audioDelete(v);
	await queueDelete([volume]);
}

/**
 * Held (shared) while downloads run in any tab or window, so clearing what an
 * interrupted download left behind never removes one still running.
 */
const DOWNLOADS_LOCK = 'bookplayer-server-downloads';
const locks = (): LockManager | undefined =>
	typeof navigator === 'undefined' ? undefined : navigator.locks;

/**
 * Delete downloads a closed tab or app left half-done under `downloads/`:
 * nothing in the library points at them. Skipped while any download runs.
 */
export async function clearStaleDownloads(): Promise<void> {
	await locks()?.request(DOWNLOADS_LOCK, { ifAvailable: true }, async (lock) => {
		if (lock) await (await getFiles()).deleteTree('downloads');
	});
}

/** Download server books and import them as local files. */
export async function downloadBooks(
	c: Connection,
	books: ServerBook[],
	onProgress?: (done: number, total: number) => void
): Promise<ServerImportResult> {
	const l = locks();
	if (!l) return download(c, books, onProgress);
	return l.request(DOWNLOADS_LOCK, { mode: 'shared' }, () => download(c, books, onProgress));
}

async function download(
	c: Connection,
	books: ServerBook[],
	onProgress?: (done: number, total: number) => void
): Promise<ServerImportResult> {
	if (!isServerKind(c.kind)) throw new Error('Not a media server');
	const client = clientFor(c.kind);
	const auth = await serverAuth(c);
	const files = await getFiles();
	const result: ServerImportResult = { added: [], skipped: 0, noAudio: 0, failed: [] };
	const info = await client.importInfo(
		auth,
		books.map((b) => b.id)
	);
	for (let i = 0; i < books.length; i++) {
		const b = books[i];
		onProgress?.(i, books.length);
		const found = info[b.id];
		const ext = found?.ext ?? b.fileName?.split('.').pop()?.toLowerCase();
		if (!ext) {
			result.noAudio++;
			continue;
		}
		const name = safeFileName(`${b.title}.${ext}`);
		if (!isAudioFile(name)) {
			result.noAudio++;
			continue;
		}
		const parts = found?.files ?? [];
		// Already here: a single file is known by its name, a volume by its server link.
		if (parts.length <= 1 ? await repo.getItemByPath(name) : await findLinked(c.kind, b.id)) {
			result.skipped++;
			continue;
		}
		// Every file lands in storage before anything is added: a failure leaves no half-book.
		const keys: string[] = [];
		try {
			if (parts.length > 1) {
				// A token per file, current when it starts: a long download outlives it.
				for (const f of parts)
					keys.push(await downloadToStore(client.fileRequest(await serverAuth(c), f.path)));
				const { volume } = await buildVolume(b, parts);
				await repo.putItem(volume);
				// Parent first: the server files the books under the volume's path.
				await queueUploadMetadata(volume);
				const names = volumeChildFileNames(parts.map((f) => f.name));
				// Every file or none: a volume missing one (storage full, say) is undone.
				let complete = false;
				try {
					const imported = await importStored(
						keys.map((key, n) => ({ key, name: names[n] })),
						volume,
						{ kind: 'here' }
					);
					complete = imported.imported.length === parts.length;
				} finally {
					if (!complete) await undoVolume(volume);
				}
				if (!complete) throw new Error('Not every file was stored');
				const cover = await fetchCover(c, b);
				if (cover) {
					await repo.putArtwork(volume.uuid, cover);
					await queueUploadMetadata(volume, { withArtwork: true });
				}
				await saveResource({
					libraryItemUuid: volume.uuid,
					providerName: c.kind,
					providerId: b.id,
					syncStatus: 'synced',
					hostId: hostIdFor(c)
				});
				result.added.push((await repo.getItem(volume.uuid)) ?? volume);
			} else {
				// Audiobookshelf's item download is a zip for a book stored in a folder: ask for its file.
				const now = await serverAuth(c);
				const req = parts[0]
					? client.fileRequest(now, parts[0].path)
					: client.downloadRequest(now, b.id);
				keys.push(await downloadToStore(req));
				const imported = await importStored([{ key: keys[0], name }], null, { kind: 'here' });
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
			}
		} catch (err) {
			if (err instanceof SessionExpiredError) {
				await markExpired(c.id);
				throw err;
			}
			if (err instanceof MultiFileError) result.failed.push(`${b.title} (several files)`);
			else result.failed.push(b.title);
			console.warn('Download failed for', b.title, err);
		} finally {
			// Imported files moved away; anything left is a download nobody took.
			for (const key of keys) await files.delete(key).catch(() => {});
		}
	}
	onProgress?.(books.length, books.length);
	return result;
}

// ---------- playback ----------

/**
 * Where a book streams from: a server link; `missing`, a server this device
 * hasn't connected (or no file on it); `expired`, a connected server that
 * refused its sign-in, to sign in again; `refused`, signed in but not allowed
 * to open it (a 403); `none`, not a server book.
 */
export type StreamSource =
	| { kind: 'url'; url: string; server: StreamServer }
	| { kind: 'missing'; provider: string }
	| { kind: 'expired'; server: StreamServer }
	| { kind: 'refused'; status: number }
	| { kind: 'none' };

/** The connection a book streams through, by its name here. */
export interface StreamServer {
	id: string;
	name: string;
}

const streams = (r: ExternalResource) =>
	isServerKind(r.providerName) && (r.syncStatus === 'stream' || r.syncStatus === 'downloaded');

/**
 * The item holding the server link a book plays from: its own, or, for a book
 * inside a streamed volume, the volume's (Android MediaServerStreams.owner).
 */
async function ownerOf(
	item: LibraryItem
): Promise<{ item: LibraryItem; link: ExternalResource } | null> {
	const own = (await resourcesOf(item.uuid)).find(streams);
	if (own) return { item, link: own };
	const path = parentPath(item.relativePath);
	if (!path) return null;
	const parent = await repo.getItemByPath(path);
	if (parent?.type !== ItemType.BOUND) return null;
	const link = (await resourcesOf(parent.uuid)).find(streams);
	return link ? { item: parent, link } : null;
}

/**
 * The server link a book or volume plays from, for the cover's badge: the one
 * playback uses (iOS `streamingResource`), a volume's for its books.
 */
export async function streamingLink(item: LibraryItem): Promise<ExternalResource | null> {
	return (await ownerOf(item))?.link ?? null;
}

/**
 * An item's files, looked up when about to play and kept a minute: a volume
 * checks every book before playing, which would otherwise be one request each.
 */
interface KeptFiles {
	at: number;
	files: Promise<StreamFile[] | null>;
	/** It answered, with files. */
	found?: boolean;
}
const filesCache = new Map<string, KeptFiles>();
const FILES_TTL_MS = 60_000;
/** On the playback path: an unreachable home server must fall through to the cloud copy quickly. */
const LOOKUP_TIMEOUT_MS = 5_000;

function keptFiles(server: Connection, providerId: string): KeptFiles | null {
	const hit = filesCache.get(`${server.id}:${providerId}`);
	return hit && Date.now() - hit.at < FILES_TTL_MS ? hit : null;
}

function lookUpFiles(
	server: Connection,
	auth: ServerAuth,
	providerId: string
): Promise<StreamFile[] | null> {
	const kept = keptFiles(server, providerId);
	if (kept) return kept.files;
	const key = `${server.id}:${providerId}`;
	const files = Promise.race([
		clientFor(server.kind as ServerKind).streamFiles(auth, providerId),
		new Promise<never>((_, reject) =>
			setTimeout(() => reject(new UnreachableError(auth.url)), LOOKUP_TIMEOUT_MS)
		)
	]);
	const entry: KeptFiles = { at: Date.now(), files };
	filesCache.set(key, entry);
	files.then(
		(f) => (entry.found = f?.length !== 0),
		// A failed lookup is asked again next time.
		() => filesCache.delete(key)
	);
	return files;
}

/** The file a volume's book plays: the one its name came from, else the one at its position. */
async function fileForChild(
	child: LibraryItem,
	volume: LibraryItem,
	files: StreamFile[]
): Promise<StreamFile | null> {
	const names = volumeChildFileNames(files.map((f) => f.name));
	const name = child.originalFileName ?? child.relativePath.split('/').pop() ?? '';
	const byName = names.indexOf(name);
	if (byName >= 0) return files[byName];
	const siblings = (await repo.childrenOf(volume.relativePath))
		.filter((k) => k.type === ItemType.BOOK)
		.sort((a, b) => a.orderRank - b.orderRank);
	if (siblings.length !== files.length) return null;
	return files[siblings.findIndex((k) => k.uuid === child.uuid)] ?? null;
}

/** A server's word on an item: its files (null: one link serves it all), or why it gave none. */
type Answer =
	| { kind: 'files'; server: Connection; auth: ServerAuth; files: StreamFile[] | null }
	| Exclude<StreamSource, { kind: 'url' | 'none' }>;

async function ask(
	server: Connection,
	link: ExternalResource,
	away?: Set<string>
): Promise<Answer> {
	if (away?.has(server.id)) return { kind: 'missing', provider: link.providerName };
	try {
		const auth = await serverAuth(server, LOOKUP_TIMEOUT_MS);
		// Ended, or unreadable (browser data reset): signing in again is the way back.
		if (!auth.token) throw new SessionExpiredError();
		return { kind: 'files', server, auth, files: await lookUpFiles(server, auth, link.providerId) };
	} catch (err) {
		if (err instanceof SessionExpiredError) {
			await markExpired(server.id);
			return { kind: 'expired', server: { id: server.id, name: server.name } };
		}
		if (err instanceof ServerHttpError && err.status === 403)
			return { kind: 'refused', status: 403 };
		if (err instanceof UnreachableError) away?.add(server.id);
		console.warn('Could not look up the files of', link.providerId, err);
		return { kind: 'missing', provider: link.providerName };
	}
}

/**
 * Asks the servers that may have a book all at once: the first with files is its
 * server, without waiting for one that's away. With none, a sign-in that ended
 * is said first, since that server may be the one.
 */
async function firstWithFiles(link: ExternalResource, away?: Set<string>): Promise<Answer> {
	const { servers } = await serversForResource(link);
	// The one that had it a moment ago, for a volume's next book.
	const kept = servers.filter((s) => keptFiles(s, link.providerId)?.found);
	const answers = (kept.length ? kept : servers).map((s) => ask(s, link, away));
	const found = answers.map(async (a) => {
		const answer = await a;
		if (answer.kind !== 'files' || answer.files?.length === 0) throw answer;
		return answer;
	});
	return Promise.any(found).catch(async () => {
		const all = await Promise.all(answers);
		return (
			all.find((a) => a.kind === 'expired') ??
			all.find((a) => a.kind === 'refused') ??
			all[0] ?? { kind: 'missing', provider: link.providerName }
		);
	});
}

/**
 * Where a book without a local file streams from, when it is a server book. `away`
 * keeps the servers that couldn't be reached, and they aren't asked again: one play
 * asks for each of a book's files, and each would wait as long as the first.
 */
export async function streamSourceFor(
	item: LibraryItem,
	away?: Set<string>
): Promise<StreamSource> {
	const owner = await ownerOf(item);
	if (!owner) return { kind: 'none' };
	const { link } = owner;
	const answer = await firstWithFiles(link, away);
	if (answer.kind !== 'files') return answer;
	const { server, auth, files } = answer;
	const client = clientFor(server.kind as ServerKind);
	const through: StreamServer = { id: server.id, name: server.name };
	// One URL per item (Jellyfin): only an item's own link names it.
	if (files === null) {
		return owner.item.uuid === item.uuid
			? { kind: 'url', url: client.mediaUrl(auth, link.providerId), server: through }
			: { kind: 'missing', provider: link.providerName };
	}
	// A book plays one file; a volume's book plays its own.
	const file =
		owner.item.uuid === item.uuid
			? files.length === 1
				? files[0]
				: null
			: await fileForChild(item, owner.item, files);
	return file
		? { kind: 'url', url: client.fileUrl(auth, file.path), server: through }
		: { kind: 'missing', provider: link.providerName };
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
	const { servers, known } = await serversForResource({
		providerName: p.providerName,
		hostId: p.hostId ?? null
	});
	let away: unknown;
	// In turn, until one takes it, as on the phones. Never all at once: one server can be
	// saved at two addresses, for two people, and this place is only the first one's.
	for (const server of servers) {
		try {
			await clientFor(server.kind as ServerKind).reportProgress(
				await serverAuth(server),
				p.providerId,
				{
					currentTime: p.currentTime ?? 0,
					percentCompleted: p.percentCompleted ?? 0,
					isFinished: !!p.isFinished,
					lastPlayDate: p.lastPlayDate ?? null
				}
			);
			return;
		} catch (err) {
			if (err instanceof SessionExpiredError) await markExpired(server.id);
			else if (
				err instanceof UnreachableError ||
				(err instanceof ServerHttpError && ![400, 403, 404].includes(err.status))
			)
				away ??= err;
		}
	}
	// Unreachable retries; anything the server refuses is final, like Android. So is one that
	// may not have the book: retried, it would hold up every other's place.
	if (known && away) throw away;
}
