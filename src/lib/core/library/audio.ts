/**
 * Audio bytes are stored by the item's uuid, so moving or renaming an item
 * never touches the file. Rows written before this change stored the file
 * under the relative path; those are migrated on first access.
 */
import { getFiles, type StoredFile } from '../storage/files';
import type { LibraryItem } from '../types';

async function locate(item: LibraryItem): Promise<string | null> {
	const files = await getFiles();
	if (await files.exists(item.uuid)) return item.uuid;
	if (item.relativePath && (await files.exists(item.relativePath))) {
		try {
			await files.move(item.relativePath, item.uuid);
			return item.uuid;
		} catch {
			return item.relativePath;
		}
	}
	return null;
}

export async function audioExists(item: LibraryItem): Promise<boolean> {
	return (await locate(item)) !== null;
}

export async function audioRead(item: LibraryItem): Promise<Blob | null> {
	const key = await locate(item);
	return key ? (await getFiles()).read(key) : null;
}

/** The book's file, read a range at a time: for anything that may be large (uploads, parsing). */
export async function audioOpen(item: LibraryItem): Promise<StoredFile | null> {
	const key = await locate(item);
	return key ? (await getFiles()).open(key) : null;
}

export async function audioUrl(item: LibraryItem): Promise<string | null> {
	const key = await locate(item);
	return key
		? (await getFiles()).playbackUrl(key, item.originalFileName ?? item.relativePath)
		: null;
}

export async function audioWrite(item: LibraryItem, blob: Blob): Promise<void> {
	await (await getFiles()).write(item.uuid, blob);
}

export async function audioDelete(item: LibraryItem): Promise<void> {
	const files = await getFiles();
	await files.delete(item.uuid);
	if (item.relativePath) await files.delete(item.relativePath);
}
