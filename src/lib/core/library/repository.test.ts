import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, type LibraryItem } from '../types';

// In-memory stand-in for the library_items table.
const rows = new Map<string, LibraryItem>();
const store = {
	get: async (_t: string, key: string) => rows.get(key),
	getAll: async () => [...rows.values()],
	getOneByIndex: async (_t: string, ix: string, v: unknown) =>
		[...rows.values()].find((r) => (r as unknown as Record<string, unknown>)[ix] === v),
	put: async (_t: string, row: LibraryItem) => void rows.set(row.uuid, row),
	putMany: async (_t: string, list: LibraryItem[]) => {
		for (const r of list) rows.set(r.uuid, r);
	}
};
vi.mock('../db', () => ({ getStore: async () => store }));

const { createFolder, mergeFromWire, renameItem, rollupPath, sortItems, toWire } =
	await import('./repository');

beforeEach(() => rows.clear());

describe('folders', () => {
	it('names the file after the folder', async () => {
		const parent = await createFolder(null, 'Shelf');
		const bound = await createFolder(parent, 'Dune', ItemType.BOUND);
		expect(parent.originalFileName).toBe('Shelf');
		expect(bound.originalFileName).toBe('Dune');
		expect(toWire(bound).originalFileName).toBe('Dune');
	});

	it('renames the file along with the folder', async () => {
		const folder = await createFolder(null, 'Old');
		const renamed = await renameItem(folder.uuid, 'New');
		expect(renamed?.originalFileName).toBe('New');
		expect(toWire(renamed!).originalFileName).toBe('New');
	});
});

/** A row at this path, kept in the table. */
function keep(relativePath: string, more: Partial<LibraryItem>): LibraryItem {
	const row = {
		uuid: relativePath,
		relativePath,
		title: relativePath,
		author: null,
		type: ItemType.BOOK,
		duration: 0,
		currentTime: 0,
		percentCompleted: 0,
		isFinished: false,
		lastPlayDate: null,
		...more
	} as LibraryItem;
	rows.set(row.uuid, row);
	return row;
}

describe('the totals of a folder and of a bound book', () => {
	const played = { currentTime: 45, percentCompleted: 0.5, isFinished: false, lastPlayDate: 7 };

	/** A bound book of two files, half-way through: playing it leaves its files at 0. */
	function boundBook(path: string, more: Partial<LibraryItem> = {}) {
		keep(path, { type: ItemType.BOUND, author: '2', duration: 90, ...played, ...more });
		keep(`${path}/1.mp3`, { duration: 50 });
		keep(`${path}/2.mp3`, { duration: 50 });
	}

	it("leaves a bound book's place alone, and takes its length and count from its files", async () => {
		boundBook('Dune');
		keep('Dune/3.mp3', { duration: 20 });
		await rollupPath('Dune');
		expect(rows.get('Dune')).toMatchObject({ ...played, duration: 120, author: '3' });
	});

	it('leaves a finished bound book finished', async () => {
		boundBook('Dune', { isFinished: true, percentCompleted: 1 });
		await rollupPath('Dune');
		expect(rows.get('Dune')).toMatchObject({ isFinished: true, percentCompleted: 1 });
	});

	it('leaves a bound book alone whose files are not listed here', async () => {
		const dune = keep('Dune', { type: ItemType.BOUND, author: null, duration: 90, ...played });
		await rollupPath('Dune');
		expect(rows.get('Dune')).toEqual(dune);
	});

	it('leaves an author someone typed for a bound book', async () => {
		boundBook('Dune', { author: 'Frank Herbert' });
		await rollupPath('Dune');
		expect(rows.get('Dune')?.author).toBe('Frank Herbert');
	});

	it('adds up a folder, where a bound book is one book', async () => {
		keep('Shelf', { type: ItemType.FOLDER, author: '0' });
		keep('Shelf/Emma.mp3', { duration: 100, currentTime: 100, isFinished: true });
		boundBook('Shelf/Dune');
		await rollupPath('Shelf/Dune');
		expect(rows.get('Shelf')).toMatchObject({
			duration: 200,
			currentTime: 145,
			author: '2',
			isFinished: false,
			lastPlayDate: 7
		});
	});
});

describe('the line under a bound book', () => {
	const wire = (details?: string) => ({ uuid: 'd', relativePath: 'Dune', type: 1, details });

	it.each([
		['the count, shown in this language', '4 Chapters', '4'],
		["an iPhone's count in its own language", '4 plików', '4 plików'],
		['an author someone typed', 'Frank Herbert', 'Frank Herbert']
	])('is kept and sent back as the phones wrote it: %s', (_, details, author) => {
		const { item } = mergeFromWire(undefined, wire(details));
		expect(item.author).toBe(author);
		expect(toWire(item).details).toBe(details);
	});

	it('stays as it is here when the server has none, and is not made up', () => {
		const local = keep('Dune', { type: ItemType.BOUND, author: '4' });
		expect(mergeFromWire(local, wire('')).item.author).toBe('4');
		const { item } = mergeFromWire(undefined, wire(''));
		expect(toWire(item).details).toBe('');
	});
});

describe('toWire', () => {
	it('falls back to the last path segment', async () => {
		const folder = await createFolder(null, 'Shelf');
		const legacy = { ...folder, relativePath: 'Shelf/TEsto', originalFileName: null };
		expect(toWire(legacy).originalFileName).toBe('TEsto');
		expect(toWire({ ...legacy, relativePath: 'Root' }).originalFileName).toBe('Root');
	});
});

describe('sortItems', () => {
	const row = (relativePath: string, orderRank: number) =>
		({ uuid: relativePath, relativePath, title: relativePath, orderRank }) as LibraryItem;

	it('orders tied ranks by path, whatever order the rows come in', () => {
		const a = row('Alpha.mp3', 0);
		const b = row('Beta.mp3', 0);
		const c = row('Gamma.mp3', 0);
		const first = row('First.mp3', -1);
		const pref = { sort: 'custom', reversed: false } as const;
		const expected = ['First.mp3', 'Alpha.mp3', 'Beta.mp3', 'Gamma.mp3'];
		expect(sortItems([a, b, c, first], pref).map((i) => i.relativePath)).toEqual(expected);
		// A saved row read back last (SQLite) stays where it was.
		expect(sortItems([b, c, first, a], pref).map((i) => i.relativePath)).toEqual(expected);
	});
});
