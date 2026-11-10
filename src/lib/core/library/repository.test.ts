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

const { createFolder, renameItem, sortItems, toWire } = await import('./repository');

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
