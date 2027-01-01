import { m } from '$lib/paraglide/messages';
import { isCount } from '$lib/core/library/repository';
import { ItemType, type LibraryItem } from '$lib/core/types';

/**
 * The line under an item's title: a book's author, how much a folder or bound book
 * holds, or what a phone wrote for it (a typed author, a count in its own language).
 */
export function authorLine(item: LibraryItem): string {
	const author = item.author ?? '';
	if (item.type === ItemType.BOOK || !isCount(author)) return author;
	return item.type === ItemType.BOUND
		? m.library_chapters({ count: author })
		: m.library_files({ count: author });
}
