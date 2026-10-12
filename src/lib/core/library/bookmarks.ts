import { uuid } from '../id';
import { BookmarkType, type Bookmark, type LibraryItem } from '../types';
import * as repo from './repository';
import { queueBookmark } from '../sync/engine';

/** Add a manual bookmark. Returns null when one already exists at that second. */
export async function addBookmark(
	item: LibraryItem,
	time: number,
	note: string | null = null
): Promise<Bookmark | null> {
	const rounded = Math.floor(time);
	const existing = (await repo.bookmarksOf(item.uuid)).find(
		(b) => Math.floor(b.time) === rounded && b.type === BookmarkType.USER
	);
	if (existing) return null;
	const b: Bookmark = {
		id: uuid(),
		bookUuid: item.uuid,
		time: rounded,
		note,
		type: BookmarkType.USER,
		active: true
	};
	await repo.putBookmark(b);
	await queueBookmark(item, b);
	return b;
}

export async function updateBookmarkNote(
	item: LibraryItem,
	bookmark: Bookmark,
	note: string | null
): Promise<void> {
	const b = { ...bookmark, note };
	await repo.putBookmark(b);
	await queueBookmark(item, b);
}

export async function deleteBookmark(item: LibraryItem, bookmark: Bookmark): Promise<void> {
	const b = { ...bookmark, active: false };
	await repo.putBookmark(b);
	await queueBookmark(item, b);
}
