import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BookmarkType, type Bookmark, type LibraryItem } from '../types';

// In-memory stand-in for the bookmarks and kv tables.
const rows = new Map<string, Bookmark>();
const kv = new Map<string, unknown>();
const store = {
	getAll: async () => [...rows.values()],
	getByIndex: async (_t: string, ix: string, v: unknown) =>
		[...rows.values()].filter((r) => (r as unknown as Record<string, unknown>)[ix] === v),
	put: async (_t: string, row: Bookmark) => void rows.set(row.id, row),
	delete: async (_t: string, key: string) => void rows.delete(key)
};
vi.mock('../db', () => ({
	getStore: async () => store,
	kvGet: async (k: string) => kv.get(k),
	kvSet: async (k: string, v: unknown) => void kv.set(k, v)
}));
vi.mock('../sync/engine', () => ({ queueBookmark: async () => undefined }));

const { addBookmark } = await import('./bookmarks');
const { bookmarksOf, purgeAutomaticMarkers } = await import('./repository');

const book = { uuid: 'b1' } as LibraryItem;
const marker = (id: string, type: BookmarkType): Bookmark => ({
	id,
	bookUuid: book.uuid,
	time: 1,
	note: null,
	type,
	active: true
});

beforeEach(() => {
	rows.clear();
	kv.clear();
});

describe('bookmarks', () => {
	it('lists only bookmarks people made', async () => {
		rows.set('m', marker('m', BookmarkType.PLAY));
		await addBookmark(book, 42);
		expect((await bookmarksOf(book.uuid)).map((b) => b.time)).toEqual([42]);
	});

	it('removes the automatic markers earlier versions saved, once', async () => {
		rows.set('p', marker('p', BookmarkType.PLAY));
		rows.set('s', marker('s', BookmarkType.SKIP));
		rows.set('z', marker('z', BookmarkType.SLEEP));
		await addBookmark(book, 42);
		await purgeAutomaticMarkers();
		expect([...rows.values()].map((b) => b.type)).toEqual([BookmarkType.USER]);
		// Already done: a later run leaves everything alone.
		rows.set('p2', marker('p2', BookmarkType.PLAY));
		await purgeAutomaticMarkers();
		expect(rows.has('p2')).toBe(true);
	});
});
