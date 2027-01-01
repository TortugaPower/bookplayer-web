import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, Tier, type LibraryItem } from '../types';

/** What this device has listed. */
let rows: LibraryItem[] = [];
vi.mock('../library/repository', () => ({
	getItem: async (uuid: string) => rows.find((r) => r.uuid === uuid),
	childrenOf: async (path: string) => rows.filter((r) => r.relativePath.startsWith(`${path}/`))
}));
vi.mock('../library/audio', () => ({
	audioOpen: vi.fn(),
	audioExists: async () => false,
	audioUrl: vi.fn()
}));
vi.mock('../integrations/media-sync', () => ({ streamSourceFor: async () => ({ kind: 'none' }) }));
let tier = Tier.PRO;
vi.mock('../auth/session', () => ({ loadAccount: async () => ({ id: 'a', tier }) }));
const fetchNow = vi.fn();
vi.mock('../sync/engine', () => ({
	fetchNow,
	freshRemoteURL: vi.fn(),
	linkLasts: vi.fn(),
	queueUpdate: vi.fn(),
	renewLinks: vi.fn(),
	rollupAndQueue: vi.fn()
}));

const { PlayerEngine } = await import('./engine');

const file = (name: string, orderRank: number) =>
	({
		uuid: name,
		relativePath: `Dune/${name}`,
		title: name,
		type: ItemType.BOOK,
		duration: 60,
		orderRank,
		synced: true
	}) as LibraryItem;
/** Half-way through on another device, and never opened here. */
const dune = {
	uuid: 'dune',
	relativePath: 'Dune',
	title: 'Dune',
	author: '4 plików',
	type: ItemType.BOUND,
	duration: 120,
	currentTime: 75,
	synced: true
} as LibraryItem;

describe('pressing a bound book whose files are not listed on this device yet', () => {
	type Loading = {
		loadFileAt(position: number, autoplay: boolean): Promise<void>;
		chaptersFor(f: LibraryItem): Promise<unknown[]>;
	};

	function player() {
		const engine = new PlayerEngine();
		const internals = engine as unknown as Loading;
		const loaded = vi.spyOn(internals, 'loadFileAt').mockResolvedValue(undefined);
		vi.spyOn(internals, 'chaptersFor').mockResolvedValue([]);
		return { engine, loaded };
	}

	function press() {
		const { engine, loaded } = player();
		return { engine, loaded, done: engine.load(dune, { autoplay: true }) };
	}

	beforeEach(() => {
		rows = [dune];
		tier = Tier.PRO;
		fetchNow.mockReset().mockResolvedValue(undefined);
	});

	it('lists them and plays on from its place, in the same press, as on iOS', async () => {
		fetchNow.mockImplementation(async () => void rows.push(file('2.mp3', 1), file('1.mp3', 0)));
		const { engine, loaded, done } = press();
		await done;
		expect(fetchNow).toHaveBeenCalledWith('Dune');
		expect(engine.state.timeline?.files.map((f) => f.item.uuid)).toEqual(['1.mp3', '2.mp3']);
		expect(loaded.mock.calls[0].slice(0, 2)).toEqual([75, true]);
		expect(engine.state.error).toBeNull();
	});

	it('says it failed when the server does not answer', async () => {
		fetchNow.mockRejectedValue(new Error('offline'));
		const { engine, loaded, done } = press();
		await done;
		expect(engine.state.error).toBe('playback');
		expect(loaded).not.toHaveBeenCalled();
	});

	it('says it has no files when the server has none either', async () => {
		const { engine, done } = press();
		await done;
		expect(engine.state.error).toBe('empty');
	});

	it('asks nothing when its files are here', async () => {
		rows.push(file('1.mp3', 0));
		await press().done;
		expect(fetchNow).not.toHaveBeenCalled();
	});

	it('says it takes a plan, without one, not that it has no files', async () => {
		tier = Tier.FREE;
		const { engine, done } = press();
		await done;
		expect(fetchNow).not.toHaveBeenCalled();
		expect(engine.state.error).toBe('tier');
	});

	it('leaves another book alone that is pressed meanwhile', async () => {
		let fail = () => {};
		fetchNow.mockImplementation(
			() => new Promise<void>((_, no) => (fail = () => no(new Error('offline'))))
		);
		const { engine, done } = press();
		await vi.waitFor(() => expect(fetchNow).toHaveBeenCalled());
		await engine.load({ ...file('Emma.mp3', 0), relativePath: 'Emma.mp3' }, { autoplay: true });
		fail();
		await done;
		expect(engine.state.item?.uuid).toBe('Emma.mp3');
		expect(engine.state.error).toBeNull();
	});

	it('takes the player over from a paused book when it is resumed here: play waits for it', async () => {
		let answer = () => {};
		fetchNow.mockImplementation(() => new Promise<void>((r) => (answer = r)));
		const { engine } = player();
		const element = { pause: vi.fn(), play: vi.fn() };
		engine.state = { ...engine.state, item: file('Emma.mp3', 0) };
		Object.assign(engine, { audio: element, fileIndex: 0 });
		const resumed = engine.load(dune, { silent: true, adopting: true });
		await vi.waitFor(() => expect(fetchNow).toHaveBeenCalled());
		await engine.play();
		expect(element.play).not.toHaveBeenCalled();
		expect(engine.state.pendingPlay).toBe(true);
		answer();
		await resumed;
	});
});
