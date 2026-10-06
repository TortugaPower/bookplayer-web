/** After progress is saved: tell Hardcover and the media servers the book came from. */
import type { LibraryItem } from '../types';
import { onProgressSaved as hardcoverProgress } from './hardcover-sync';
import { onServerProgress } from './media-sync';

export async function onProgressSaved(item: LibraryItem): Promise<void> {
	await hardcoverProgress(item);
	await onServerProgress(item);
}
