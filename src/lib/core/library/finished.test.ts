import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, type LibraryItem } from '../types';

let rows: LibraryItem[] = [];
vi.mock('./repository', () => ({
	putItem: async (item: LibraryItem) => {
		rows = rows.map((r) => (r.uuid === item.uuid ? item : r));
	},
	descendantsOf: async (path: string) => rows.filter((r) => r.relativePath.startsWith(`${path}/`))
}));
const queuePositionChange = vi.fn<(item: LibraryItem) => Promise<void>>(async () => {});
const rollupAndQueue = vi.fn<(item: LibraryItem) => Promise<void>>(async () => {});
vi.mock('../sync/engine', () => ({ queuePositionChange, rollupAndQueue }));
const onProgressSaved = vi.fn<(item: LibraryItem) => Promise<void>>(async () => {});
vi.mock('../integrations/progress', () => ({ onProgressSaved }));

const { setFinished } = await import('./finished');

const row = (relativePath: string, type: ItemType, duration = 50) =>
	({
		uuid: relativePath,
		relativePath,
		type,
		duration,
		currentTime: 10,
		percentCompleted: 0.1,
		isFinished: false
	}) as LibraryItem;
const at = (path: string) => rows.find((r) => r.relativePath === path)!;
const sent = (call: { mock: { calls: LibraryItem[][] } }) =>
	call.mock.calls.map(([i]) => i.relativePath);

beforeEach(() => {
	vi.clearAllMocks();
	rows = [
		row('Shelf', ItemType.FOLDER, 150),
		row('Shelf/Emma.mp3', ItemType.BOOK),
		row('Shelf/Dune', ItemType.BOUND, 100),
		row('Shelf/Dune/1.mp3', ItemType.BOOK),
		row('Shelf/Dune/2.mp3', ItemType.BOOK)
	];
});

describe('marking finished', () => {
	it('marks a bound book itself, and leaves its files as they were', async () => {
		await setFinished([at('Shelf/Dune')], true);
		expect(at('Shelf/Dune')).toMatchObject({
			isFinished: true,
			currentTime: 100,
			percentCompleted: 1
		});
		expect(at('Shelf/Dune/1.mp3')).toMatchObject({ isFinished: false, currentTime: 10 });
		for (const call of [queuePositionChange, onProgressSaved])
			expect(sent(call)).toEqual(['Shelf/Dune']);
		expect(sent(rollupAndQueue)).toEqual(['Shelf/Dune']);
	});

	it('marks the books in a folder, a bound book as one of them', async () => {
		await setFinished([at('Shelf')], true);
		expect(sent(queuePositionChange)).toEqual(['Shelf/Emma.mp3', 'Shelf/Dune']);
		expect(at('Shelf/Dune').isFinished).toBe(true);
	});

	it('starts a finished bound book over when it is marked unfinished', async () => {
		await setFinished([at('Shelf/Dune')], true);
		await setFinished([at('Shelf/Dune')], false);
		expect(at('Shelf/Dune')).toMatchObject({ isFinished: false, currentTime: 0 });
	});
});
