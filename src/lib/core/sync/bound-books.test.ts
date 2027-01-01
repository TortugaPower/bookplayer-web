import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, Tier, type LibraryItem } from '../types';

vi.mock('$env/static/public', () => ({
	PUBLIC_API_BASE_URL: '',
	PUBLIC_WEB_APP_URL: '',
	PUBLIC_REVENUECAT_API_KEY: ''
}));
const contents = vi.fn();
vi.mock('../api/library', () => ({ libraryApi: { contents }, preferencesApi: {} }));
let tier = Tier.PRO;
vi.mock('../auth/session', () => ({ loadAccount: async () => ({ id: 'a', tier }) }));
vi.mock('../integrations/external', () => ({ mergeResourcesFromWire: vi.fn() }));
const putItems = vi.fn(async () => {});
const deleteItemDeep = vi.fn();
/** The containers a rollup changed. */
let rolledUp: LibraryItem[] = [];
vi.mock('../library/repository', async (original) => ({
	...(await original<typeof import('../library/repository')>()),
	getItemByPath: async () => undefined,
	childrenOf: async () => [],
	rollupPath: async () => rolledUp,
	putItems,
	deleteItemDeep
}));
const enqueue = vi.fn();
vi.mock('./outbox', async (original) => ({
	...(await original<typeof import('./outbox')>()),
	enqueue: async (...args: unknown[]) => void enqueue(...args)
}));

const { fetchNow, rollupAndQueue } = await import('./engine');

beforeEach(() => {
	vi.clearAllMocks();
	tier = Tier.PRO;
	rolledUp = [];
});

describe('listing the files of a pressed bound book', () => {
	afterEach(() => void vi.useRealTimers());

	it('is done at once, whatever is queued', async () => {
		contents.mockResolvedValue({ content: [{ uuid: 'one', relativePath: 'Dune/1.mp3' }] });
		await fetchNow('Dune');
		expect(contents.mock.calls[0][0]).toBe('Dune/');
		expect(putItems).toHaveBeenCalledWith([expect.objectContaining({ uuid: 'one' })]);
		expect(enqueue).not.toHaveBeenCalled();
	});

	it('is not asked for without a plan, so files can still be added to an empty one', async () => {
		tier = Tier.FREE;
		await fetchNow('Dune');
		expect(contents).not.toHaveBeenCalled();
	});

	it('fails when the server does not answer, or takes longer than a press waits', async () => {
		contents.mockRejectedValueOnce(new Error('offline'));
		await expect(fetchNow('Dune')).rejects.toThrow('offline');
		vi.useFakeTimers();
		let answer: (list: object) => void = () => {};
		contents.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const pressed = expect(fetchNow('Dune')).rejects.toThrow('No answer yet');
		await vi.advanceTimersByTimeAsync(15_000);
		await pressed;
		// The next press finds them.
		answer({ content: [{ uuid: 'one', relativePath: 'Dune/1.mp3' }] });
		await vi.advanceTimersByTimeAsync(0);
		expect(putItems).toHaveBeenCalledTimes(1);
	});
});

describe('what is above a book that played', () => {
	const row = (uuid: string, type: ItemType) => ({ uuid, relativePath: uuid, type }) as LibraryItem;

	it('is sent, but not a bound book it is a file of: its progress is its own', async () => {
		rolledUp = [row('dune', ItemType.BOUND), row('shelf', ItemType.FOLDER)];
		await rollupAndQueue({ ...row('one', ItemType.BOOK), relativePath: 'shelf/dune/1.mp3' });
		expect(enqueue.mock.calls.map((c) => c[2])).toEqual(['update:shelf']);
	});
});
