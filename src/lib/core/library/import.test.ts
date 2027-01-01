import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, type LibraryItem } from '../types';

let rows: LibraryItem[] = [];
const rollupPath = vi.fn();
vi.mock('./repository', () => ({
	childrenOf: async (path: string) => rows.filter((r) => r.relativePath.startsWith(`${path}/`)),
	nextOrderRank: async () => rows.length,
	getItemByPath: async (path: string) => rows.find((r) => r.relativePath === path),
	putItem: async (row: LibraryItem) => void rows.push(row),
	putChapters: vi.fn(),
	rollupPath
}));
const fetchNow = vi.fn();
vi.mock('../sync/engine', () => ({ fetchNow, queueUploadMetadata: vi.fn() }));
vi.mock('../storage/files', () => ({ getFiles: async () => ({ write: vi.fn() }) }));
vi.mock('./metadata-thread', () => ({
	parseOffThread: async () => ({ duration: 30, chapters: [], artwork: null })
}));
vi.mock('../integrations/hardcover-sync', () => ({ queueAutoMatch: vi.fn() }));

const { importFiles, FilesNotListedError } = await import('./import');

const dune = { uuid: 'dune', relativePath: 'Dune', type: ItemType.BOUND } as LibraryItem;
const file = (name: string) =>
	({ relativePath: `Dune/${name}`, type: ItemType.BOOK }) as LibraryItem;
const add = (name: string, folder = dune, onProgress = () => {}) =>
	importFiles([new File(['x'], name)], null, { kind: 'existingFolder', folder }, onProgress);

describe('adding a file to a bound book', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		rows = [dune];
	});

	it('lists the ones it has first, when it was never opened on this device', async () => {
		const onProgress = vi.fn();
		fetchNow.mockImplementation(async () => {
			// Importing from here on, for the dialog: no second press adds the file twice.
			expect(onProgress).toHaveBeenCalledWith({ total: 1, done: 0, current: '' });
			rows.push(file('1.mp3'), file('2.mp3'));
		});
		const { imported } = await add('2.mp3', dune, onProgress);
		expect(fetchNow).toHaveBeenCalledWith('Dune');
		// One of them has that name already.
		expect(imported.map((i) => i.relativePath)).toEqual(['Dune/2-1.mp3']);
		expect(rollupPath).toHaveBeenCalledWith('Dune');
	});

	it('adds nothing when they cannot be listed: its place would be past the end of the new one', async () => {
		fetchNow.mockRejectedValue(new Error('offline'));
		await expect(add('3.mp3')).rejects.toBeInstanceOf(FilesNotListedError);
		expect(rows).toEqual([dune]);
	});

	it('asks nothing for one whose files are here, or for a folder', async () => {
		await add('3.mp3', { ...dune, type: ItemType.FOLDER });
		await add('4.mp3');
		expect(fetchNow).not.toHaveBeenCalled();
	});
});
