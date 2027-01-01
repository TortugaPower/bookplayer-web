/**
 * Mark items finished or unfinished. A folder applies to every book inside it; a
 * bound book is one book, marked itself and not its files, as on Android. Each
 * book's progress is synced (and sent to Hardcover and media servers), then the
 * folders above it re-total their progress.
 */
import { ItemType, type LibraryItem } from '../types';
import * as repo from './repository';
import { queuePositionChange, rollupAndQueue } from '../sync/engine';
import { onProgressSaved } from '../integrations/progress';
import { parentPath } from '../paths';

export async function setFinished(items: LibraryItem[], finished: boolean): Promise<void> {
	const books = new Map<string, LibraryItem>();
	for (const item of items) for (const book of await booksIn(item)) books.set(book.uuid, book);
	// One rollup per parent folder is enough.
	const byParent = new Map<string, LibraryItem>();
	for (const book of books.values()) {
		const updated: LibraryItem = {
			...book,
			isFinished: finished,
			currentTime: finished ? book.duration : 0,
			percentCompleted: finished ? 1 : 0
		};
		await repo.putItem(updated);
		await queuePositionChange(updated);
		await onProgressSaved(updated);
		byParent.set(parentPath(updated.relativePath), updated);
	}
	for (const [parent, book] of byParent) if (parent) await rollupAndQueue(book);
}

/** The item itself when it plays as one book; a folder's books, with a bound book as one of them. */
async function booksIn(item: LibraryItem): Promise<LibraryItem[]> {
	if (item.type !== ItemType.FOLDER) return [item];
	const inside = await repo.descendantsOf(item.relativePath);
	const bound = inside.filter((d) => d.type === ItemType.BOUND).map((d) => `${d.relativePath}/`);
	return inside.filter(
		(d) => d.type !== ItemType.FOLDER && !bound.some((path) => d.relativePath.startsWith(path))
	);
}
