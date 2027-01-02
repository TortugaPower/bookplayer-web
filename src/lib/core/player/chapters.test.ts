import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, type Chapter, type LibraryItem } from '../types';

const stored = new Map<string, Chapter[]>();
vi.mock('../library/repository', () => ({
	chaptersOf: vi.fn(async (uuid: string) => stored.get(uuid) ?? []),
	getArtwork: vi.fn(async () => null),
	putArtwork: vi.fn(async () => undefined),
	putChapters: vi.fn(async (uuid: string, c: Chapter[]) => void stored.set(uuid, c))
}));
vi.mock('../library/audio', () => ({
	audioOpen: vi.fn(async () => null),
	audioExists: vi.fn(),
	audioUrl: vi.fn()
}));
const streamSourceFor = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({
	kind: 'none'
}));
vi.mock('../integrations/media-sync', () => ({ streamSourceFor }));
vi.mock('../sync/engine', () => ({
	freshRemoteURL: vi.fn(async () => 'https://bucket.s3.amazonaws.com/book.m4b?sig'),
	queueUpdate: vi.fn(),
	requestFetch: vi.fn(),
	rollupAndQueue: vi.fn()
}));
const parseRemote = vi.fn();
vi.mock('../library/metadata', async (original) => ({
	...(await original<typeof import('../library/metadata')>()),
	parseRemote: (...a: unknown[]) => parseRemote(...a)
}));

const repo = await import('../library/repository');
const { PlayerEngine } = await import('./engine');

const book = {
	uuid: 'b1',
	type: ItemType.BOOK,
	title: 'Dune',
	relativePath: 'Dune.m4b',
	duration: 600,
	hasLocalFile: false
} as LibraryItem;
const parsed = {
	duration: 600,
	artwork: null,
	chapters: [
		{ id: 'c1', title: 'One', start: 0, duration: 300, index: 0 },
		{ id: 'c2', title: 'Two', start: 300, duration: 300, index: 1 }
	]
};
type WithChapters = { chaptersFor(f: LibraryItem): Promise<Chapter[]> };
const chaptersFor = (e: InstanceType<typeof PlayerEngine>, f = book) =>
	(e as unknown as WithChapters).chaptersFor(f);

describe('chapters of a cloud book', () => {
	beforeEach(() => {
		stored.clear();
		parseRemote.mockReset();
		vi.mocked(repo.putChapters).mockClear();
		vi.mocked(repo.putArtwork).mockClear();
	});

	it('stores the chapters it reads', async () => {
		parseRemote.mockResolvedValue(parsed);
		const got = await chaptersFor(new PlayerEngine());
		expect(got.map((c) => c.title)).toEqual(['One', 'Two']);
		expect(stored.get('b1')?.map((c) => c.title)).toEqual(['One', 'Two']);
	});

	it("doesn't wait again for a server the load found away", async () => {
		parseRemote.mockResolvedValue(parsed);
		const engine = Object.assign(new PlayerEngine(), { away: new Set(['home']) });
		await chaptersFor(engine as unknown as InstanceType<typeof PlayerEngine>);
		expect(streamSourceFor).toHaveBeenLastCalledWith(book, new Set(['home']));
	});

	it("plays with one chapter when they can't be read, without storing it", async () => {
		parseRemote.mockResolvedValue(null);
		const engine = new PlayerEngine();
		expect((await chaptersFor(engine)).map((c) => c.title)).toEqual(['Dune']);
		expect(repo.putChapters).not.toHaveBeenCalled();
		// Not again this session: every load would wait on the same failing read.
		parseRemote.mockResolvedValue(parsed);
		expect((await chaptersFor(engine)).map((c) => c.title)).toEqual(['Dune']);
		expect(parseRemote).toHaveBeenCalledTimes(1);
		// The next session (a new engine) tries again.
		expect((await chaptersFor(new PlayerEngine())).map((c) => c.title)).toEqual(['One', 'Two']);
	});

	it('reads again, once a session, a book stored with the one-chapter fallback', async () => {
		stored.set('b1', [
			{ id: 'x', bookUuid: 'b1', title: 'Dune', start: 0, duration: 600, index: 0 }
		]);
		parseRemote.mockResolvedValue(parsed);
		const engine = new PlayerEngine();
		expect((await chaptersFor(engine)).map((c) => c.title)).toEqual(['One', 'Two']);
		expect(parseRemote).toHaveBeenCalledTimes(1);
	});

	it('trusts a fallback it already read again this session', async () => {
		stored.set('b1', [
			{ id: 'x', bookUuid: 'b1', title: 'Dune', start: 0, duration: 600, index: 0 }
		]);
		parseRemote.mockResolvedValue({ ...parsed, chapters: [] });
		const engine = new PlayerEngine();
		await chaptersFor(engine);
		await chaptersFor(engine);
		expect(parseRemote).toHaveBeenCalledTimes(1);
	});

	it('keeps the embedded cover when the server has none', async () => {
		const cover = new Blob(['png']);
		parseRemote.mockResolvedValue({ ...parsed, artwork: cover });
		await chaptersFor(new PlayerEngine());
		expect(repo.putArtwork).toHaveBeenCalledWith('b1', cover);
	});

	it("leaves the server's cover in place", async () => {
		parseRemote.mockResolvedValue({ ...parsed, artwork: new Blob(['png']) });
		await chaptersFor(new PlayerEngine(), { ...book, artworkURL: 'https://bucket/thumb.jpg?sig' });
		expect(repo.putArtwork).not.toHaveBeenCalled();
	});
});
