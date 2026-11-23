/**
 * Mark items finished or unfinished. A folder or bound book applies to every
 * book inside it. Each book's progress is synced (and sent to Hardcover and
 * media servers), then the folders above it re-total their progress.
 */
import { ItemType, type LibraryItem } from '../types';
import * as repo from './repository';
import { queuePositionChange, rollupAndQueue } from '../sync/engine';
import { onProgressSaved } from '../integrations/progress';
import { parentPath } from '../paths';

export async function setFinished(items: LibraryItem[], finished: boolean): Promise<void> {
	const books = new Map<string, LibraryItem>();
	for (const item of items) {
		if (item.type === ItemType.BOOK) books.set(item.uuid, item);
		else
			for (const d of await repo.descendantsOf(item.relativePath))
				if (d.type === ItemType.BOOK) books.set(d.uuid, d);
	}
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
