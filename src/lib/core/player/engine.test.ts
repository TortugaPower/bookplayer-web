import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, type LibraryItem } from '../types';

// play() checks storage before touching the element; a full disk stops it there,
// which is enough to tell "went on to play" from "loaded again".
const files = { storageCritical: vi.fn(async () => true) };
vi.mock('../storage/files', () => ({ getFiles: async () => files }));
const streamSourceFor = vi.fn(
	async () => ({ kind: 'none' }) as { kind: string; provider?: string }
);
vi.mock('../integrations/media-sync', () => ({ streamSourceFor }));
const appFetch = vi.fn(async () => new Response(null, { status: 404 }));
vi.mock('../net', async (original) => ({ ...(await original<object>()), appFetch }));

const { PlayerEngine } = await import('./engine');

const book = { uuid: 'b1', type: ItemType.BOOK, title: 'Dune' } as LibraryItem;

/** The engine's private fields that decide whether play() reloads. */
type Internals = { audio: unknown; fileIndex: number };

/** As after the element's first `playing`. */
const sounded = (engine: object) => Object.assign(engine, { playedThisLoad: true });

describe('play()', () => {
	let engine: InstanceType<typeof PlayerEngine>;
	let load: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		engine = new PlayerEngine();
		engine.state = { ...engine.state, item: book };
		load = vi.spyOn(engine, 'load').mockResolvedValue(undefined);
		files.storageCritical.mockClear();
	});

	it('loads again, once, when the last load failed (no file playing)', async () => {
		(engine as unknown as Internals).audio = {};
		(engine as unknown as Internals).fileIndex = -1;
		await engine.play();
		expect(load).toHaveBeenCalledTimes(1);
		expect(load).toHaveBeenCalledWith(book, { autoplay: true });
		expect(files.storageCritical).not.toHaveBeenCalled();
	});

	it('loads again when the file it has broke, e.g. once its server is connected', async () => {
		(engine as unknown as Internals).audio = { error: { code: 4 } };
		(engine as unknown as Internals).fileIndex = 0;
		await engine.play();
		expect(load).toHaveBeenCalledExactlyOnceWith(book, { autoplay: true });
	});

	it('loads when nothing has been loaded yet', async () => {
		await engine.play();
		expect(load).toHaveBeenCalledTimes(1);
	});

	it('does nothing while a load is under way', async () => {
		engine.state = { ...engine.state, loading: true };
		await engine.play();
		expect(load).not.toHaveBeenCalled();
		expect(files.storageCritical).not.toHaveBeenCalled();
	});

	it('plays the loaded file without loading again', async () => {
		(engine as unknown as Internals).audio = {};
		(engine as unknown as Internals).fileIndex = 0;
		await engine.play();
		expect(load).not.toHaveBeenCalled();
		expect(files.storageCritical).toHaveBeenCalledTimes(1);
		expect(engine.state.storageFull).toBe(true);
	});

	it('does nothing with no book', async () => {
		engine.state = { ...engine.state, item: null };
		await engine.play();
		expect(load).not.toHaveBeenCalled();
	});

	describe('asking the server first, as on iOS and Android', () => {
		let finish: (stored: LibraryItem | null) => void;
		const playedHere = { ...book, currentTime: 51, lastPlayDate: 1_000_000 };

		beforeEach(() => {
			engine.state = { ...engine.state, item: playedHere };
			(engine as unknown as Internals).audio = { pause: vi.fn() };
			(engine as unknown as Internals).fileIndex = 0;
			engine.waitBeforePlay = () =>
				new Promise<LibraryItem | null>((resolve) => (finish = resolve));
		});

		it('plays once the server has answered, from where it is when nothing is newer', async () => {
			const playing = engine.play();
			await new Promise((r) => setTimeout(r, 0));
			expect(files.storageCritical).not.toHaveBeenCalled();
			finish(playedHere);
			await playing;
			expect(load).not.toHaveBeenCalled();
			expect(files.storageCritical).toHaveBeenCalledTimes(1);
		});

		it('moves to a newer play from another device before it starts', async () => {
			const elsewhere = { ...book, currentTime: 115, lastPlayDate: 2_000_000 };
			const playing = engine.play();
			finish(elsewhere);
			await playing;
			const moved = { silent: true, adopting: true, autoplay: true };
			expect(load).toHaveBeenCalledExactlyOnceWith(elsewhere, moved);
			expect(files.storageCritical).not.toHaveBeenCalled();
		});

		it('counts as playing while it waits: a book resumed from another device leaves it alone', async () => {
			const playing = engine.play();
			expect(engine.aboutToPlay).toBe(true);
			finish(playedHere);
			await playing;
			expect(engine.aboutToPlay).toBe(false);
			void engine.play();
			await engine.pause();
			expect(engine.aboutToPlay).toBe(false);
		});

		it('asks once, and starts from there, when you jump while it waits', async () => {
			const ask = vi.fn(engine.waitBeforePlay!);
			const files = [{ item: { ...book, relativePath: 'Dune.mp3' }, start: 0, duration: 200 }];
			Object.assign(engine, {
				waitBeforePlay: ask,
				audio: { readyState: 4, duration: 200 },
				saveProgress: vi.fn()
			});
			const timeline = { files, chapters: [], duration: 200 };
			engine.state = { ...engine.state, timeline, duration: 200 };
			const playing = engine.play();
			await engine.seek(90);
			finish(playedHere);
			await playing;
			expect(ask).toHaveBeenCalledTimes(1);
			expect(engine.state.position).toBe(90);
		});

		it("doesn't play after a pause while it waits", async () => {
			const playing = engine.play();
			await engine.pause();
			finish(playedHere);
			await playing;
			expect(files.storageCritical).not.toHaveBeenCalled();
		});
	});
});

describe('moving on to the next book', () => {
	const next = { uuid: 'b3', type: ItemType.BOOK, title: 'Next' } as LibraryItem;
	type Moving = { siblings: LibraryItem[]; autoplayNext(): Promise<void> };

	it('asks the server for it first, as a play you asked for does: it is another book', async () => {
		const engine = new PlayerEngine();
		engine.state = { ...engine.state, item: book };
		const internals = engine as unknown as Moving;
		internals.siblings = [book, next];
		const asked: LibraryItem[] = [];
		engine.waitBeforePlay = (item) => {
			asked.push(item);
			// Never answers: the load stops here, which is all this needs
			return new Promise<LibraryItem | null>(() => undefined);
		};
		void internals.autoplayNext();
		await new Promise((r) => setTimeout(r, 0));
		expect(asked).toEqual([next]);
	});

	describe('a finished next book, with Restart finished books on', () => {
		const finished = {
			...next,
			currentTime: 600,
			duration: 3_600,
			isFinished: true,
			percentCompleted: 17,
			lastPlayDate: 1_000_000
		} as LibraryItem;

		/** The book the load went on with once the server answered `stored`. */
		async function loadedAfter(stored: LibraryItem): Promise<LibraryItem | null> {
			const engine = new PlayerEngine();
			engine.state = { ...engine.state, item: book };
			vi.spyOn(engine, 'saveBeforeLeaving').mockResolvedValue(undefined);
			const internals = engine as unknown as Moving;
			internals.siblings = [book, finished];
			engine.waitBeforePlay = async () => stored;
			// What follows the check (account, files) isn't faked: only the book it went on with counts
			await internals.autoplayNext().catch(() => undefined);
			return engine.state.item;
		}

		it('starts it over when the server has nothing newer', async () => {
			expect(await loadedAfter(finished)).toMatchObject({ currentTime: 0, isFinished: false });
		});

		it('starts at a newer play from another device instead, as on iOS', async () => {
			const elsewhere = {
				...finished,
				currentTime: 30,
				isFinished: false,
				lastPlayDate: 2_000_000
			};
			expect(await loadedAfter(elsewhere)).toMatchObject({
				currentTime: 30,
				lastPlayDate: 2_000_000
			});
		});
	});
});

describe('a book that cannot play', () => {
	const missing = { uuid: 'b2', type: ItemType.BOOK, title: 'Gone' } as LibraryItem;
	const next = { uuid: 'b3', type: ItemType.BOOK, title: 'Next' } as LibraryItem;
	type Skipping = {
		siblings: LibraryItem[];
		advanceOnFailure: boolean;
		reportAndSkip(
			reason: string,
			item: LibraryItem,
			file: LibraryItem,
			autoplay?: boolean
		): Promise<void>;
	};

	it('waits for the problem to be closed before moving on', async () => {
		const engine = new PlayerEngine();
		const load = vi.spyOn(engine, 'load').mockResolvedValue(undefined);
		const internals = engine as unknown as Skipping;
		internals.siblings = [book, missing, next];
		internals.advanceOnFailure = true;
		await internals.reportAndSkip('missing', missing, missing, true);
		expect(engine.state.problem?.skipped).toBe(true);
		expect(load).not.toHaveBeenCalled();
		await engine.dismissProblem();
		expect(engine.state.problem).toBeNull();
		expect(load).toHaveBeenCalledWith(next, { autoplay: true, silent: true, continuing: true });
	});

	it('plays the next one after a pressed book that cannot load, and so never got to play', async () => {
		const engine = new PlayerEngine();
		const load = vi.spyOn(engine, 'load').mockResolvedValue(undefined);
		const internals = engine as unknown as Skipping;
		internals.siblings = [book, missing, next];
		internals.advanceOnFailure = true;
		engine.state = { ...engine.state, playing: false, loading: true, pendingPlay: true };
		await internals.reportAndSkip('refused', missing, missing);
		await engine.dismissProblem();
		expect(load).toHaveBeenCalledWith(next, expect.objectContaining({ autoplay: true }));
	});

	it.each([false, true])(
		'moves on after one that breaks only if it sounded (%s)',
		async (played) => {
			const engine = new PlayerEngine();
			const internals = engine as unknown as Skipping & { onMediaError(): Promise<void> };
			internals.siblings = [missing, next];
			engine.state = { ...engine.state, item: missing, playing: true };
			if (played) sounded(engine);
			await internals.onMediaError();
			expect(engine.state.problem?.skipped).toBe(played);
		}
	);

	it('stays put when the problem is closed to fix it', async () => {
		const engine = new PlayerEngine();
		const load = vi.spyOn(engine, 'load').mockResolvedValue(undefined);
		const internals = engine as unknown as Skipping;
		internals.siblings = [book, missing, next];
		internals.advanceOnFailure = true;
		await internals.reportAndSkip('missing', missing, missing, true);
		engine.clearProblem();
		await engine.dismissProblem();
		expect(load).not.toHaveBeenCalled();
	});
});

describe.each([
	['S3', 404],
	['CloudFront', 403]
])('a cloud file that is not there (%s: HTTP %i)', (_, status) => {
	type Failing = {
		remoteSource: string | null;
		resignedAt: { file: string; position: number } | null;
		onMediaError(): Promise<void>;
	};
	const streamed = { uuid: 'b4', type: ItemType.BOOK, title: 'Walking Disaster' } as LibraryItem;

	beforeEach(() => void appFetch.mockResolvedValueOnce(new Response(null, { status })));

	function failOnCloud() {
		const engine = new PlayerEngine();
		engine.state = { ...engine.state, item: streamed };
		const internals = engine as unknown as Failing;
		internals.remoteSource = 'https://cloud.example/file.m4b';
		// Already signed again: straight to finding out why.
		internals.resignedAt = { file: streamed.uuid, position: engine.state.position };
		return engine;
	}

	it('asks to connect the server a book streams from on another device: it was never uploaded', async () => {
		streamSourceFor.mockResolvedValueOnce({ kind: 'missing', provider: 'audiobookshelf' });
		const engine = failOnCloud();
		await (engine as unknown as Failing).onMediaError();
		expect(engine.state.problem?.reason).toBe('server_missing');
		expect(engine.state.problem?.detail).toBe('audiobookshelf');
	});

	it('still reports the refusal when the server check fails', async () => {
		streamSourceFor.mockRejectedValueOnce(new Error('store closed'));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const engine = failOnCloud();
		await (engine as unknown as Failing).onMediaError();
		expect(engine.state.problem?.reason).toBe('refused');
		expect(engine.state.problem?.detail).toBe(String(status));
		warn.mockRestore();
	});

	it('says the server refused it for a book with no media server', async () => {
		streamSourceFor.mockResolvedValueOnce({ kind: 'none' });
		const engine = failOnCloud();
		await (engine as unknown as Failing).onMediaError();
		expect(engine.state.problem?.reason).toBe('refused');
		expect(engine.state.problem?.detail).toBe(String(status));
	});
});

describe('leaving a book (another book loads, the tab closes)', () => {
	it('saves it while it plays', async () => {
		const engine = new PlayerEngine();
		const save = vi.spyOn(engine, 'saveProgress').mockResolvedValue(undefined);
		engine.state = { ...engine.state, item: book, playing: true };
		sounded(engine);
		await engine.saveBeforeLeaving();
		expect(save).toHaveBeenCalledWith(true);
	});

	it('saves nothing for a book that was starting and never sounded', async () => {
		const engine = new PlayerEngine();
		const save = vi.spyOn(engine, 'saveProgress').mockResolvedValue(undefined);
		(engine as unknown as Internals).audio = { pause: vi.fn() };
		engine.state = { ...engine.state, item: book, playing: true };
		await engine.saveBeforeLeaving();
		await engine.pause();
		expect(save).not.toHaveBeenCalled();
	});

	it('pausing saves only a book that was playing', async () => {
		const engine = new PlayerEngine();
		const save = vi.spyOn(engine, 'saveProgress').mockResolvedValue(undefined);
		(engine as unknown as Internals).audio = { pause: vi.fn() };
		engine.state = { ...engine.state, item: book, playing: false };
		await engine.pause();
		expect(save).not.toHaveBeenCalled();
		engine.state = { ...engine.state, playing: true };
		sounded(engine);
		await engine.pause();
		expect(save).toHaveBeenCalledWith(true);
	});

	it('saves the spot when the browser pauses it on its own (headphones gone)', async () => {
		const engine = new PlayerEngine();
		const save = vi.spyOn(engine, 'saveProgress').mockResolvedValue(undefined);
		const elementPaused = () => (engine as unknown as { onElementPause(): void }).onElementPause();
		sounded(engine);
		engine.state = { ...engine.state, item: book, playing: true };
		elementPaused();
		expect(engine.state.playing).toBe(false);
		expect(save).toHaveBeenCalledWith(true);
		// The player's own pauses set playing first: not saved twice.
		save.mockClear();
		elementPaused();
		expect(save).not.toHaveBeenCalled();
	});

	it("doesn't stamp a book that only sat here as played now", async () => {
		const engine = new PlayerEngine();
		const save = vi.spyOn(engine, 'saveProgress').mockResolvedValue(undefined);
		engine.state = { ...engine.state, item: book, playing: false };
		await engine.saveBeforeLeaving();
		expect(save).not.toHaveBeenCalled();
	});
});

describe('a book streaming from a signed link', () => {
	const link = (hoursLeft: number) =>
		`https://library.example/Book.m4b?Expires=${Math.floor(Date.now() / 1000 + hoursLeft * 3600)}`;
	type Streaming = Internals & {
		remoteSource: string | null;
		sourceFor(): Promise<string>;
		onMediaError(): Promise<void>;
		startLoaded(): Promise<void>;
		seekElement(local: number): Promise<void>;
		onEnded(): Promise<void>;
		onElementPause(): void;
		onTimeUpdate(): void;
	};

	// The sleep timer's clock, which starts whenever the book plays.
	beforeEach(
		() => void vi.stubGlobal('window', { setInterval: vi.fn(() => 7), clearInterval: vi.fn() })
	);
	afterEach(() => void vi.unstubAllGlobals());

	/** An hour-long book at 1000 s, from a link with this long left; the server has `next` for it. */
	function streaming(hoursLeft: number, next = link(7 * 24)) {
		const engine = new PlayerEngine();
		const internals = engine as unknown as Streaming;
		const audio = { src: '', readyState: 1, currentTime: 1000, duration: 3600, ended: false };
		const load = vi.fn();
		internals.audio = Object.assign(audio, { load });
		internals.fileIndex = 0;
		const remoteSource = link(hoursLeft);
		internals.remoteSource = remoteSource;
		const item = { ...book, relativePath: 'Book.m4b', duration: 3600, currentTime: 1000 };
		engine.state = {
			...engine.state,
			item,
			position: 1000,
			duration: 3600,
			timeline: { files: [{ item, start: 0, duration: 3600 }], chapters: [], duration: 3600 }
		} as typeof engine.state;
		const save = vi.spyOn(engine, 'saveProgress').mockResolvedValue(undefined);
		const sourceFor = vi.spyOn(internals, 'sourceFor').mockImplementation(async () => {
			internals.remoteSource = next === 'the same' ? remoteSource : next;
			return internals.remoteSource;
		});
		return { engine, internals, audio, load, save, sourceFor, next };
	}

	it('moves to a new link, at the spot asked for, once less than a day is left', async () => {
		const { engine, audio, load, next } = streaming(23);
		await engine.seek(2000);
		expect(audio.src).toBe(next);
		expect(load).toHaveBeenCalledTimes(1);
		expect(audio.currentTime).toBe(2000);
	});

	it('stays on a link with more left, and on one the server has no newer link for', async () => {
		const fine = streaming(25);
		await fine.engine.seek(2000);
		expect(fine.sourceFor).not.toHaveBeenCalled();
		const offline = streaming(23, 'the same');
		await offline.engine.seek(2000);
		expect(offline.load).not.toHaveBeenCalled();
		expect(offline.audio.currentTime).toBe(2000);
		offline.sourceFor.mockRejectedValueOnce(new Error('offline'));
		await offline.engine.seek(3000);
		expect(offline.load).not.toHaveBeenCalled();
		expect(offline.audio.currentTime).toBe(3000);
	});

	it('goes on following the book after a jump to a file it has no source for', async () => {
		const { engine, internals, audio, sourceFor } = streaming(25);
		const [file] = engine.state.timeline!.files;
		const timeline = { files: [file, { ...file, start: 3600 }], chapters: [], duration: 7200 };
		engine.state = { ...engine.state, duration: 7200, timeline };
		sourceFor.mockRejectedValueOnce(new Error('No playable URL'));
		await expect(engine.seek(5000)).rejects.toThrow('No playable URL');
		audio.currentTime = 1001;
		internals.onTimeUpdate();
		expect(engine.state.position).toBe(1001);
	});

	it("isn't finished when WebKit ends it early, as it does an MP3 whose link is refused", async () => {
		const { internals, audio, save, sourceFor } = streaming(25);
		const playsTo = (seconds: number) => {
			audio.currentTime = seconds;
			internals.onTimeUpdate();
		};
		await internals.onEnded();
		expect(sourceFor).toHaveBeenCalledTimes(1);
		// It plays on with the new link, until that one is refused too.
		playsTo(2500);
		await internals.onEnded();
		expect(sourceFor).toHaveBeenCalledTimes(2);
		expect(save).not.toHaveBeenCalled();
		// It ends there again: the file is just shorter than its stored length.
		await internals.onEnded();
		expect(sourceFor).toHaveBeenCalledTimes(2);
		expect(save).toHaveBeenCalledWith(true, true);
	});

	it("isn't finished when Firefox says it ended, at its full length, right after an error", async () => {
		const { engine, internals, audio, save } = streaming(25);
		Object.assign(audio, { currentTime: 3600, ended: true, error: { code: 2 } });
		internals.onTimeUpdate();
		await internals.onEnded();
		expect(engine.state.position).toBe(1000);
		expect(save).not.toHaveBeenCalled();
	});

	it("keeps your place when it can't load: Chrome then says it's at 0, and pauses", () => {
		const { engine, internals, audio, save } = streaming(25);
		engine.state = { ...engine.state, playing: true };
		Object.assign(audio, { currentTime: 0, error: { code: 4 } });
		internals.onTimeUpdate();
		internals.onElementPause();
		expect(engine.state).toMatchObject({ position: 1000, playing: false });
		expect(save).not.toHaveBeenCalled();
	});

	it('stays paused when Pause is pressed during a jump that needs a new link', async () => {
		const { engine, audio, sourceFor, next } = streaming(23);
		const play = vi.fn(async () => undefined);
		Object.assign(audio, { play, pause: vi.fn() });
		engine.state = { ...engine.state, playing: true };
		const server = answering(sourceFor);
		const jump = engine.seek(2000);
		await settled();
		await engine.pause();
		server.give(next);
		await jump;
		expect(play).not.toHaveBeenCalled();
		expect(engine.state).toMatchObject({ position: 2000, playing: false });
	});

	it('plays on at your speed, with the sleep timer counting, once it has a new link', async () => {
		const { engine, internals, audio } = streaming(25);
		const play = vi.fn(async () => undefined);
		Object.assign(audio, { play });
		engine.state = { ...engine.state, playing: true, speed: 1.5 };
		await internals.onMediaError();
		expect(audio).toMatchObject({ currentTime: 1000, playbackRate: 1.5 });
		expect(play).toHaveBeenCalledTimes(1);
		expect(window.setInterval).toHaveBeenCalledTimes(1);
	});

	it('gets a new link each time the stream breaks, but only one for the same place', async () => {
		const { engine, internals, audio, sourceFor } = streaming(25);
		Object.assign(audio, { pause: vi.fn(), removeAttribute: vi.fn() });
		await internals.onMediaError();
		engine.state = { ...engine.state, position: 2000 };
		await internals.onMediaError();
		expect(sourceFor).toHaveBeenCalledTimes(2);
		expect(engine.state.problem).toBeNull();
		appFetch.mockResolvedValueOnce(new Response(null, { status: 500 }));
		await internals.onMediaError();
		expect(sourceFor).toHaveBeenCalledTimes(2);
		expect(engine.state.problem?.reason).toBe('refused');
	});

	it('leaves alone another book pressed while it waits for a new link, whether it gets one or not', async () => {
		const { engine, internals, audio, load, sourceFor } = streaming(25);
		const pressOther = () => {
			(internals as unknown as { loadToken: number }).loadToken++;
			engine.state = { ...engine.state, item: { ...book, uuid: 'b2' } };
		};
		sourceFor.mockImplementationOnce(async () => {
			pressOther();
			return link(7 * 24);
		});
		await internals.onMediaError();
		engine.state = { ...engine.state, position: 2000 };
		sourceFor.mockImplementationOnce(async () => {
			pressOther();
			throw new Error('offline');
		});
		await internals.onMediaError();
		expect(audio.src).toBe('');
		expect(load).not.toHaveBeenCalled();
		expect(engine.state).toMatchObject({ item: { uuid: 'b2' }, problem: null });
	});

	/** Everything that can go on without the server's answer has. */
	const settled = () => new Promise((r) => setTimeout(r, 0));

	/** The server's answer for a new link, given when told. */
	function answering(sourceFor: ReturnType<typeof streaming>['sourceFor']) {
		let give!: (link: string) => void;
		let fail!: (err: Error) => void;
		sourceFor.mockImplementationOnce(
			() => new Promise((resolve, reject) => ([give, fail] = [resolve, reject]))
		);
		return { give: (link: string) => give(link), fail: () => fail(new Error('offline')) };
	}

	it.each([
		['in the same file', 2000, 0],
		['to another file of a volume', 5000, 1]
	])('makes a jump pressed meanwhile once it has a new link, %s', async (_, target, fileIndex) => {
		const { engine, internals, audio, sourceFor, next } = streaming(25);
		const play = vi.fn(async () => undefined);
		Object.assign(audio, { play });
		const [file] = engine.state.timeline!.files;
		const second = { ...file, item: { ...file.item, uuid: 'b9' }, start: 3600 };
		const timeline = { files: [file, second], chapters: [], duration: 7200 };
		engine.state = { ...engine.state, playing: true, duration: 7200, timeline };
		const server = answering(sourceFor);
		const broke = internals.onMediaError();
		internals.onElementPause(); // Chrome's, right after the error
		const jump = engine.seek(target);
		await settled();
		// Not on the broken element: WebKit would end the book there.
		expect(audio.currentTime).toBe(1000);
		server.give(next);
		await Promise.all([broke, jump]);
		expect(engine.state).toMatchObject({ position: target, playing: true });
		// Where it broke, and again where the jump landed.
		expect(play).toHaveBeenCalledTimes(2);
		expect(internals.fileIndex).toBe(fileIndex);
		expect(audio.currentTime).toBe(target % 3600);
	});

	it('leaves the broken element alone when there is no new link', async () => {
		const { engine, internals, audio, sourceFor } = streaming(25);
		Object.assign(audio, { pause: vi.fn(), removeAttribute: vi.fn() });
		const start = vi.spyOn(internals, 'startLoaded');
		engine.state = { ...engine.state, playing: true };
		const server = answering(sourceFor);
		const broke = internals.onMediaError();
		const pressed = [engine.seek(2000), engine.play()];
		await settled();
		appFetch.mockRejectedValueOnce(new TypeError('offline'));
		server.fail();
		await Promise.all([broke, ...pressed]);
		expect(audio.currentTime).toBe(1000);
		expect(start).not.toHaveBeenCalled();
		expect(engine.state.problem?.reason).toBe('unreachable');
	});

	it('goes on with a file refused as it loads only once it has a new link', async () => {
		const { engine, internals, audio, load, sourceFor, next } = streaming(25);
		const play = vi.fn(async () => undefined);
		Object.assign(audio, { play });
		const [file] = engine.state.timeline!.files;
		const second = { ...file, item: { ...file.item, uuid: 'b9' }, start: 3600 };
		const timeline = { files: [file, second], chapters: [], duration: 7200 };
		engine.state = { ...engine.state, playing: true, duration: 7200, timeline };
		sourceFor.mockResolvedValueOnce(link(25));
		const server = answering(sourceFor);
		load.mockImplementationOnce(() => void internals.onMediaError());
		const jump = engine.seek(5000);
		await settled();
		expect(play).not.toHaveBeenCalled();
		server.give(next);
		await jump;
		expect(audio).toMatchObject({ src: next, currentTime: 1400 });
		expect(play).toHaveBeenCalled();
	});

	it("doesn't wait for the length of a file that is refused", async () => {
		const { internals, audio } = streaming(25);
		const events = new EventTarget();
		Object.assign(audio, {
			readyState: 0,
			addEventListener: events.addEventListener.bind(events),
			removeEventListener: events.removeEventListener.bind(events)
		});
		let over = false;
		void internals.seekElement(1000).then(() => (over = true));
		events.dispatchEvent(new Event('error'));
		await settled();
		expect(over).toBe(true);
	});

	it('reports a new link that is refused too, once', async () => {
		const { engine, internals, audio, load, sourceFor } = streaming(25);
		Object.assign(audio, { pause: vi.fn(), removeAttribute: vi.fn() });
		load.mockImplementation(() => {
			Object.assign(audio, { error: { code: 4 } });
			void internals.onMediaError();
		});
		appFetch.mockClear();
		appFetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
		await internals.onMediaError();
		await settled();
		expect(sourceFor).toHaveBeenCalledTimes(1);
		expect(appFetch).toHaveBeenCalledTimes(1);
		expect(engine.state.problem).toMatchObject({ reason: 'refused', detail: '403' });
	});

	it('stays paused when Pause is pressed while it waits for a new link', async () => {
		const { engine, internals, audio, sourceFor, next } = streaming(25);
		const play = vi.fn(async () => undefined);
		Object.assign(audio, { play, pause: vi.fn() });
		engine.state = { ...engine.state, playing: true };
		const server = answering(sourceFor);
		const broke = internals.onMediaError();
		await engine.pause();
		server.give(next);
		await broke;
		expect(audio.src).toBe(next);
		expect(play).not.toHaveBeenCalled();
	});

	it('takes a new link when Play is pressed in an app left open for days', async () => {
		files.storageCritical.mockResolvedValueOnce(false);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { engine, audio, next } = streaming(23);
		let playedFrom = '';
		// Refused, as without a fresh click: the start ends here, which is all this needs.
		const play = async () => {
			playedFrom = audio.src;
			throw new DOMException('', 'NotAllowedError');
		};
		Object.assign(audio, { play });
		await engine.play();
		expect(playedFrom).toBe(next);
		warn.mockRestore();
	});

	describe('at the end of a file of a bound book', () => {
		/** Its first file, an hour long, just ended: the element pauses right before it says so. */
		function firstFileEnded() {
			const s = streaming(25);
			const play = vi.fn(async () => undefined);
			Object.assign(s.audio, { play, pause: vi.fn(), ended: true, currentTime: 3600 });
			const [file] = s.engine.state.timeline!.files;
			const chapter = {
				title: 'One',
				start: 0,
				duration: 3600,
				chapterOffset: 0,
				fileIndex: 0,
				index: 0
			};
			const timeline = {
				files: [file, { ...file, start: 3600 }],
				chapters: [chapter, { ...chapter, start: 3600, fileIndex: 1, index: 1 }],
				duration: 7200
			};
			s.engine.state = {
				...s.engine.state,
				playing: true,
				position: 3600,
				chapterIndex: 0,
				duration: 7200,
				timeline
			};
			return { ...s, play };
		}

		it.each([
			['goes on to the next one', 'off', true],
			['stops there when the sleep timer ends with the chapter', 'chapter', false]
		] as const)('%s', async (_, sleep, goesOn) => {
			const { engine, internals, save, play } = firstFileEnded();
			engine.setSleep(sleep);
			internals.onElementPause();
			expect(save).not.toHaveBeenCalled();
			await internals.onEnded();
			expect(engine.state).toMatchObject({ position: 3600, playing: goesOn });
			expect(play).toHaveBeenCalledTimes(goesOn ? 1 : 0);
		});

		it('stops at the next one and says so when it has no source now', async () => {
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			const { engine, internals, sourceFor, save } = firstFileEnded();
			sourceFor.mockRejectedValueOnce(new Error('No playable URL'));
			await internals.onEnded();
			expect(engine.state).toMatchObject({
				position: 3600,
				chapterIndex: 1,
				playing: false,
				error: 'playback'
			});
			expect(internals.fileIndex).toBe(-1);
			expect(save).toHaveBeenCalledWith(true);
			warn.mockRestore();
		});
	});
});

describe('pressing another book', () => {
	const other = { uuid: 'b2', type: ItemType.BOOK, title: 'Emma', currentTime: 42 } as LibraryItem;
	type Handing = Internals & { loadToken: number; timelineItem: string | null };

	/** An engine playing `book`, whose server check for the next press never answers until told. */
	function playingEngine() {
		const engine = new PlayerEngine();
		const audio = { pause: vi.fn(), play: vi.fn(async () => undefined), paused: false };
		audio.pause.mockImplementation(() => (audio.paused = true));
		const internals = engine as unknown as Handing;
		internals.audio = audio;
		internals.fileIndex = 0;
		internals.timelineItem = book.uuid;
		sounded(engine);
		engine.state = {
			...engine.state,
			item: book,
			playing: true,
			timeline: { chapters: [] } as never
		};
		const save = vi.spyOn(engine, 'saveProgress').mockResolvedValue(undefined);
		let answer: (stored: LibraryItem | null) => void = () => undefined;
		engine.waitBeforePlay = () => new Promise((resolve) => (answer = resolve));
		return { engine, audio, internals, save, answer: (s: LibraryItem | null) => answer(s) };
	}

	it('saves and stops the playing book, and shows the new one loading, on the press', async () => {
		const { engine, audio, save } = playingEngine();
		void engine.load(other, { autoplay: true });
		await new Promise((r) => setTimeout(r, 0));
		// Still waiting on the server: the switch didn't wait for it.
		expect(save).toHaveBeenCalledWith(true);
		expect(audio.pause).toHaveBeenCalled();
		expect(engine.state).toMatchObject({
			item: other,
			loading: true,
			playing: false,
			timeline: null,
			position: 42,
			chapterIndex: -1
		});
	});

	it('stops a load still running for a book pressed before', async () => {
		const { engine, internals } = playingEngine();
		const before = internals.loadToken;
		void engine.load(other, { autoplay: true });
		await new Promise((r) => setTimeout(r, 0));
		// Any earlier load compares against this token and returns.
		expect(internals.loadToken).toBeGreaterThan(before);
	});

	it('shows Pause while the pressed book loads; pressing it cancels the play, and Play arms it again', async () => {
		const { engine, internals } = playingEngine();
		void engine.load(other, { autoplay: true });
		await new Promise((r) => setTimeout(r, 0));
		expect(engine.state).toMatchObject({ playing: false, loading: true, pendingPlay: true });
		const token = internals.loadToken;
		await engine.toggle();
		// Still the pressed book, still loading (it ends up paused), nothing pending.
		expect(engine.state).toMatchObject({ item: other, loading: true, pendingPlay: false });
		expect(internals.loadToken).toBe(token);
		await engine.toggle();
		expect(engine.state).toMatchObject({ item: other, loading: true, pendingPlay: true });
	});

	it('gives way to a book chosen after it without playing it (Next during the server check)', async () => {
		const { engine, answer } = playingEngine();
		const pressed = engine.load(other, { autoplay: true });
		await new Promise((r) => setTimeout(r, 0));
		const third = { uuid: 'b3', type: ItemType.BOOK, title: 'Third' } as LibraryItem;
		// No autoplay, no server check: it stops at whatever comes after the handover here.
		void engine.load(third).catch(() => undefined);
		await new Promise((r) => setTimeout(r, 0));
		answer(other);
		await pressed.catch(() => undefined);
		expect(engine.state.item?.uuid).toBe('b3');
	});

	describe('gives way to a fetch that moves the same book to another device’s place', () => {
		const there = { currentTime: 90, lastPlayDate: 2_000_000 };
		const adopting = { silent: true, adopting: true, autoplay: true };

		it('while a pressed card waits for the server', async () => {
			const { engine, internals, answer } = playingEngine();
			const pressed = engine.load(other, { autoplay: true });
			await new Promise((r) => setTimeout(r, 0));
			void engine.load({ ...other, ...there }, adopting).catch(() => undefined);
			const token = internals.loadToken;
			answer({ ...other, ...there });
			await pressed;
			// That load plays it: the press starts no other.
			expect(internals.loadToken).toBe(token);
			expect(engine.state).toMatchObject({ position: 90, pendingPlay: true });
		});

		it('while Play waits for the server', async () => {
			const { engine, internals, answer } = playingEngine();
			engine.state = { ...engine.state, playing: false };
			const start = vi.spyOn(internals as unknown as { startLoaded(): void }, 'startLoaded');
			const playing = engine.play();
			void engine.load({ ...book, ...there }, adopting).catch(() => undefined);
			answer({ ...book, ...there });
			await playing;
			expect(start).not.toHaveBeenCalled();
			expect(engine.state).toMatchObject({ position: 90, pendingPlay: true });
		});
	});

	it('lets the last of two quick presses win, whichever server check answers last', async () => {
		const { engine, save } = playingEngine();
		// The playing book's save takes a moment: the second press lands during it.
		const saves: (() => void)[] = [];
		save.mockImplementation(() => new Promise<void>((r) => saves.push(r)));
		const answers: ((s: LibraryItem | null) => void)[] = [];
		engine.waitBeforePlay = () => new Promise((resolve) => answers.push(resolve));
		const third = { uuid: 'b3', type: ItemType.BOOK, title: 'Third' } as LibraryItem;
		const first = engine.load(other, { autoplay: true }).catch(() => undefined);
		await new Promise((r) => setTimeout(r, 0));
		void engine.load(third, { autoplay: true }).catch(() => undefined);
		for (const done of saves) done();
		await new Promise((r) => setTimeout(r, 0));
		// The second press's check answers first, the first press's last.
		answers.at(-1)?.(third);
		await new Promise((r) => setTimeout(r, 0));
		answers[0]?.(other);
		await first;
		expect(engine.state.item?.uuid).toBe('b3');
	});

	it("knows the pressed book's own folder at once, for Next and Previous during the load", async () => {
		const { engine } = playingEngine();
		const third = { uuid: 'b3', type: ItemType.BOOK, title: 'Third' } as LibraryItem;
		void engine.load(other, { autoplay: true, siblings: [other, third] });
		await new Promise((r) => setTimeout(r, 0));
		expect(engine.state).toMatchObject({ item: other, hasNext: true, hasPrevious: false });
		const load = vi.spyOn(engine, 'load').mockResolvedValue(undefined);
		await engine.nextBook();
		expect(load).toHaveBeenCalledWith(third, { autoplay: true });
	});

	it('plays the next book when Next is pressed while a pressed book loads to play', async () => {
		const { engine, internals } = playingEngine();
		const third = { uuid: 'b3', type: ItemType.BOOK, title: 'Third' } as LibraryItem;
		(internals as unknown as { siblings: LibraryItem[] }).siblings = [book, other, third];
		void engine.load(other, { autoplay: true });
		await new Promise((r) => setTimeout(r, 0));
		const load = vi.spyOn(engine, 'load').mockResolvedValue(undefined);
		await engine.nextBook();
		expect(load).toHaveBeenCalledWith(third, { autoplay: true });
	});

	it('puts back the previous book as its save left it, not as it was before', async () => {
		const { engine, save } = playingEngine();
		const finished = { ...book, isFinished: true, lastPlayDate: 9_000_000 };
		// The save on leaving updates the book (as saveProgress does).
		save.mockImplementation(async () => void (engine.state = { ...engine.state, item: finished }));
		void engine.load(other, { autoplay: true });
		await new Promise((r) => setTimeout(r, 0));
		const internals = engine as unknown as {
			handoverSnapshot: { item: LibraryItem } | null;
			restore(snap: unknown): void;
		};
		(internals as unknown as { startTicks: () => void }).startTicks = () => undefined;
		internals.restore(internals.handoverSnapshot);
		expect(engine.state.item).toMatchObject({ isFinished: true, lastPlayDate: 9_000_000 });
	});

	it('keeps the previous book paused when Pause was pressed before the pressed one failed', async () => {
		const { engine, audio, internals } = playingEngine();
		const snapshot = (engine as unknown as { snapshot(): unknown }).snapshot();
		void engine.load(other, { autoplay: true });
		await new Promise((r) => setTimeout(r, 0));
		await engine.pause();
		// The pressed book can't start: the previous one is put back.
		(internals as unknown as { restore(snap: unknown): void }).restore(snapshot);
		await new Promise((r) => setTimeout(r, 0));
		expect(audio.play).not.toHaveBeenCalled();
		expect(engine.state).toMatchObject({ item: book, playing: false });
	});

	it('goes on playing the previous book when the pressed one cannot start', async () => {
		const engine = new PlayerEngine();
		const audio = { paused: true, play: vi.fn(async () => void (audio.paused = false)) };
		const internals = engine as unknown as Handing & {
			restore(snap: unknown): void;
		};
		internals.audio = audio;
		(internals as unknown as { startTicks: () => void }).startTicks = () => undefined;
		engine.state = { ...engine.state, item: other, loading: true };
		internals.restore({
			item: book,
			timeline: null,
			position: 10,
			duration: 100,
			chapterIndex: 0,
			playing: true,
			isVideo: true,
			hasNext: false,
			hasPrevious: false,
			siblings: [],
			pausedAt: null,
			fileIndex: 0,
			timelineItem: book.uuid
		});
		await new Promise((r) => setTimeout(r, 0));
		expect(audio.play).toHaveBeenCalledOnce();
		// A video book comes back with its picture.
		expect(engine.state).toMatchObject({
			item: book,
			playing: true,
			loading: false,
			isVideo: true
		});
	});
});

describe('putting the previous book back', () => {
	it("doesn't take the player back from a book pressed since", async () => {
		const engine = new PlayerEngine();
		let started: () => void = () => undefined;
		const audio = {
			paused: true,
			play: vi.fn(() => new Promise<void>((r) => (started = r)))
		};
		const internals = engine as unknown as Internals & {
			loadToken: number;
			restore(snap: unknown): void;
		};
		internals.audio = audio;
		(internals as unknown as { startTicks: () => void }).startTicks = () => undefined;
		internals.restore({
			item: book,
			timeline: null,
			position: 10,
			duration: 100,
			chapterIndex: 0,
			playing: true,
			isVideo: true,
			hasNext: false,
			hasPrevious: false,
			siblings: [],
			pausedAt: null,
			fileIndex: 0,
			timelineItem: book.uuid
		});
		// Another book is pressed while the old one is starting again.
		internals.loadToken++;
		engine.state = { ...engine.state, item: { ...book, uuid: 'b9' }, loading: true };
		started();
		await new Promise((r) => setTimeout(r, 0));
		expect(engine.state.playing).toBe(false);
	});
});

describe('play pressed during a load that did not ask the server', () => {
	it('asks the server before it starts, once the book is loaded', async () => {
		const engine = new PlayerEngine();
		const audio = {
			readyState: 1,
			currentTime: 0,
			duration: 100,
			muted: false,
			playbackRate: 1,
			volume: 1,
			paused: true,
			load: vi.fn(),
			pause: vi.fn(),
			play: vi.fn(async () => undefined)
		};
		const internals = engine as unknown as Internals & {
			loadToken: number;
			sourceFor(item: LibraryItem): Promise<string>;
			loadFileAt(position: number, autoplay: boolean, token: number): Promise<void>;
		};
		internals.audio = audio;
		internals.fileIndex = -1;
		internals.sourceFor = async () => 'blob:book';
		const timeline = {
			files: [{ item: { ...book, relativePath: 'Dune.m4b' }, start: 0, duration: 100 }],
			chapters: [
				{ title: 'Dune', start: 0, duration: 100, chapterOffset: 0, fileIndex: 0, index: 0 }
			],
			duration: 100
		};
		// A load without autoplay (the restore at launch), with Play pressed meanwhile.
		engine.state = { ...engine.state, item: book, timeline, loading: true, pendingPlay: true };
		const play = vi.spyOn(engine, 'play').mockResolvedValue(undefined);
		await internals.loadFileAt(0, false, internals.loadToken);
		expect(play).toHaveBeenCalledOnce();
	});
});

/** Lets a play through: by default a full disk stops it. */
function withRoom() {
	beforeEach(() => void files.storageCritical.mockResolvedValue(false));
	afterEach(() => void files.storageCritical.mockResolvedValue(true));
}

describe('starting a pressed file', () => {
	withRoom();

	/** A file loading to play from `place`; `told` is what the element hears, in order. */
	function press(place: number, { volume = 1, speed = 1, readyState = 1 } = {}) {
		const engine = new PlayerEngine();
		const told: string[] = [];
		const audio = Object.assign(new EventTarget(), {
			readyState,
			duration: 100,
			load: () => told.push('load'),
			pause: () => told.push('pause'),
			play: async () => void told.push('play')
		});
		for (const name of ['src', 'muted', 'volume', 'playbackRate', 'currentTime']) {
			let value: unknown;
			Object.defineProperty(audio, name, {
				get: () => value,
				set: (v) => void told.push(`${name} ${(value = v)}`)
			});
		}
		const internals = engine as unknown as Internals & {
			loadToken: number;
			loadFileAt(position: number, autoplay: boolean, token: number): Promise<void>;
		};
		Object.assign(internals, {
			audio,
			fileIndex: -1,
			sourceFor: async () => 'blob:book',
			saveProgress: vi.fn(),
			startTicks: vi.fn()
		});
		const timeline = {
			files: [{ item: { ...book, relativePath: 'Dune.mp3' }, start: 0, duration: 100 }],
			chapters: [],
			duration: 100
		};
		const loading = { item: book, timeline, duration: 100, loading: true, pendingPlay: true };
		engine.state = { ...engine.state, ...loading, volume, speed };
		const done = internals.loadFileAt(place, true, internals.loadToken);
		return { engine, audio, told, done };
	}

	it('plays once it is at its place, and never muted: WebKit ends an MP3 that starts silent', async () => {
		const { told, done } = press(40, { speed: 1.5, volume: 0.8 });
		await done;
		expect(told).toEqual([
			'src blob:book',
			'load',
			'playbackRate 1.5',
			'volume 0.8',
			'currentTime 40',
			'play'
		]);
	});

	it('knows its place before its file has loaded, and steps back from past its real end', async () => {
		const { audio, told, done } = press(100, { readyState: 0 });
		await vi.waitFor(() => expect(told).toContain('currentTime 100'));
		expect(told).not.toContain('play');
		audio.dispatchEvent(new Event('loadedmetadata'));
		audio.dispatchEvent(new Event('seeked'));
		await done;
		expect(told.slice(-2)).toEqual(['currentTime 99', 'play']);
	});

	it('is not quite silent with the volume at 0 either', async () => {
		const { told, done } = press(40, { volume: 0 });
		await done;
		const volume = told.find((t) => t.startsWith('volume'));
		expect(Number(volume?.split(' ')[1])).toBeGreaterThan(0);
	});

	it('waits for a file that takes long to load, and a Pause pressed meanwhile holds', async () => {
		vi.useFakeTimers();
		const { engine, audio, told, done } = press(40, { readyState: 0 });
		await vi.advanceTimersByTimeAsync(20_000);
		void engine.pause();
		audio.dispatchEvent(new Event('loadedmetadata'));
		audio.dispatchEvent(new Event('seeked'));
		await done;
		vi.useRealTimers();
		expect(told).not.toContain('play');
	});

	it('keeps a jump made while the file still loads, once it has loaded too', async () => {
		vi.useFakeTimers();
		const { engine, audio, done } = press(40, { readyState: 0 });
		await vi.advanceTimersByTimeAsync(0);
		void engine.pause();
		void engine.seek(10);
		await vi.advanceTimersByTimeAsync(5000);
		audio.dispatchEvent(new Event('loadedmetadata'));
		audio.dispatchEvent(new Event('seeked'));
		await done;
		vi.useRealTimers();
		expect(engine.state.position).toBe(10);
	});

	it('plays a stream that cannot be moved to its place, which says nothing of it', async () => {
		vi.useFakeTimers();
		const { audio, told, done } = press(40, { readyState: 0 });
		await vi.advanceTimersByTimeAsync(0);
		Object.assign(audio, { seeking: true });
		audio.dispatchEvent(new Event('loadedmetadata'));
		await vi.advanceTimersByTimeAsync(2000);
		expect(told).not.toContain('play');
		await vi.advanceTimersByTimeAsync(1000);
		await done;
		vi.useRealTimers();
		expect(told.filter((t) => t.startsWith('currentTime'))).toEqual(['currentTime 40']);
	});

	it('starts a new book as soon as it has loaded: there is no move to wait for', async () => {
		const { audio, told, done } = press(0, { readyState: 0 });
		await vi.waitFor(() => expect(told).toContain('currentTime 0'));
		const before = Date.now();
		audio.dispatchEvent(new Event('loadedmetadata'));
		await done;
		expect(told.at(-1)).toBe('play');
		expect(Date.now() - before).toBeLessThan(1000);
		expect(told.at(-1)).toBe('play');
	});

	it('plays when Play follows a Pause while it still loads', async () => {
		const { engine, audio, told, done } = press(40, { readyState: 0 });
		await vi.waitFor(() => expect(told).toContain('load'));
		engine.pause();
		await engine.play();
		audio.dispatchEvent(new Event('loadedmetadata'));
		audio.dispatchEvent(new Event('seeked'));
		await done;
		expect(told.filter((t) => t === 'play' || t === 'pause').at(-1)).toBe('play');
	});
});

describe('a play that waits for data', () => {
	withRoom();

	/** A loaded book whose play() keeps waiting, as on a slow connection. */
	function loaded(state: object = {}) {
		const engine = new PlayerEngine();
		let refuse: (err: Error) => void = () => {};
		const interrupted = () => refuse(new DOMException('interrupted', 'AbortError'));
		const play = vi.fn(() => new Promise<void>((_, reject) => (refuse = reject)));
		const audio = { readyState: 4, error: null as object | null, play, pause: interrupted };
		Object.assign(engine, { audio, fileIndex: 0, saveProgress: vi.fn() });
		engine.state = { ...engine.state, item: book, ...state };
		return { engine, audio, play, refuse: (err: Error) => refuse(err) };
	}

	it('counts as playing, and as loading, until it has the data', async () => {
		const { engine, play } = loaded();
		void engine.play();
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		expect(engine.state).toMatchObject({ playing: true, loading: true });
	});

	it('does not start after a Pause while it still moves to where it starts', async () => {
		const finished = { item: { ...book, isFinished: true }, position: 100, duration: 100 };
		const { engine, play } = loaded(finished);
		let moved = () => {};
		vi.spyOn(engine, 'seek').mockImplementation(() => new Promise((done) => (moved = done)));
		const done = engine.play();
		await vi.waitFor(() => expect(engine.seek).toHaveBeenCalled());
		await engine.pause();
		moved();
		await done;
		expect(play).not.toHaveBeenCalled();
		expect(engine.state).toMatchObject({ playing: false, loading: false });
	});

	it('does not start after a Pause while it looks at the space left', async () => {
		let look = () => {};
		const looked = new Promise<boolean>((done) => (look = () => done(false)));
		files.storageCritical.mockReturnValueOnce(looked);
		const { engine, play } = loaded();
		const done = engine.play();
		await vi.waitFor(() => expect(engine.state.playing).toBe(true));
		await engine.pause();
		look();
		await done;
		expect(play).not.toHaveBeenCalled();
		expect(engine.state).toMatchObject({ playing: false, loading: false });
	});

	it('does not start after a Pause while the volume boost wakes up', async () => {
		const { engine, play } = loaded();
		let awake = () => {};
		const resume = vi.fn(() => new Promise<void>((done) => (awake = done)));
		Object.assign(engine, { ctx: { state: 'suspended', resume } });
		const done = engine.play();
		await vi.waitFor(() => expect(resume).toHaveBeenCalled());
		await engine.pause();
		awake();
		await done;
		expect(play).not.toHaveBeenCalled();
		expect(engine.state).toMatchObject({ playing: false, loading: false });
	});

	it('is called off by a Pause, without an error', async () => {
		const { engine, play } = loaded();
		const done = engine.play();
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		await engine.pause();
		await done;
		expect(play).toHaveBeenCalledTimes(1);
		expect(engine.state).toMatchObject({ playing: false, loading: false, error: null });
	});

	it('is not tried again after a Pause while it waits to be', async () => {
		const { engine, audio, play, refuse } = loaded();
		let canPlay = () => {};
		const addEventListener = (_: string, go: () => void) => (canPlay = go);
		Object.assign(audio, { readyState: 1, addEventListener });
		const done = engine.play();
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		// A new link cut in, not a pause.
		refuse(new DOMException('interrupted', 'AbortError'));
		await new Promise((r) => setTimeout(r, 0));
		await engine.pause();
		canPlay();
		await done;
		expect(play).toHaveBeenCalledTimes(1);
	});

	it('has no error to show when two jumps in a row cut in on it', async () => {
		const { engine, play, refuse } = loaded();
		const done = engine.play();
		for (const times of [1, 2]) {
			await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(times));
			refuse(new DOMException('interrupted', 'AbortError'));
		}
		await done;
		expect(engine.state.error).toBe(null);
	});

	it('goes on loading through a jump made before its first sound', async () => {
		const files = [{ item: { ...book, relativePath: 'Dune.mp3' }, start: 0, duration: 100 }];
		const timeline = { files, chapters: [], duration: 100 };
		const { engine, play } = loaded({ playing: true, loading: true, timeline, duration: 100 });
		void engine.seek(50);
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		expect(engine.state.loading).toBe(true);
	});

	it('stays paused when the Pause comes while a jump waits for its data', async () => {
		const timeline = { files: [], chapters: [], duration: 100 };
		const { engine, play } = loaded({ playing: true, timeline, duration: 100 });
		Object.assign(engine, { loadFileAt: vi.fn() });
		const jump = engine.seek(50);
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		await engine.pause();
		await jump;
		expect(engine.state.playing).toBe(false);
	});

	it('leaves another book alone that was pressed while a jump still loaded', async () => {
		const timeline = { files: [], chapters: [], duration: 100 };
		const { engine, play } = loaded({ playing: true, timeline, duration: 100 });
		Object.assign(engine, { loadFileAt: async () => Object.assign(engine, { loadToken: 99 }) });
		await engine.seek(50);
		expect(play).not.toHaveBeenCalled();
		// Nor is it saved as played now.
		expect(engine.saveProgress).not.toHaveBeenCalled();
	});

	it('leaves another book alone when it cannot get ready, and that one was pressed', async () => {
		const finished = { item: { ...book, isFinished: true }, position: 100, duration: 100 };
		const { engine } = loaded(finished);
		let fail = () => {};
		const moving = new Promise<void>((_, no) => (fail = () => no(new Error('offline'))));
		const seek = vi.spyOn(engine, 'seek').mockReturnValue(moving);
		const done = engine.play();
		await vi.waitFor(() => expect(seek).toHaveBeenCalled());
		Object.assign(engine, { loadToken: 99 });
		fail();
		await done;
		expect(engine.state).toMatchObject({ playing: true, loading: true, error: null });
	});

	it('leaves another book alone that was pressed meanwhile', async () => {
		const { engine, play, refuse } = loaded();
		const done = engine.play();
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		Object.assign(engine, { loadToken: 99 });
		engine.state = { ...engine.state, playing: true, loading: true };
		refuse(new DOMException('interrupted', 'AbortError'));
		await done;
		expect(play).toHaveBeenCalledTimes(1);
		expect(engine.state).toMatchObject({ playing: true, loading: true, error: null });
	});

	it('ends its wave with a Pause before the first sound', async () => {
		const { engine } = loaded({ playing: true, loading: true });
		await engine.pause();
		expect(engine.state).toMatchObject({ playing: false, loading: false });
	});

	it('leaves a file that breaks meanwhile to the reconnect, which has its own message', async () => {
		const { engine, audio, play, refuse } = loaded();
		const done = engine.play();
		await vi.waitFor(() => expect(play).toHaveBeenCalled());
		audio.error = {};
		refuse(new DOMException('failed', 'NotSupportedError'));
		await done;
		expect(engine.state.error).toBeNull();
	});
});

describe('the loading wave through a switch', () => {
	/** An engine whose media element is a stand-in that events can be fired on. */
	function withElement(loaded: [start: number, end: number]) {
		const element = Object.assign(new EventTarget(), {
			setAttribute: () => undefined,
			paused: true,
			readyState: 4,
			currentTime: 40,
			buffered: { length: 1, start: () => loaded[0], end: () => loaded[1] }
		});
		vi.stubGlobal('document', { createElement: () => element });
		const engine = new PlayerEngine();
		void engine.media;
		vi.unstubAllGlobals();
		return { engine, element };
	}

	it('ends with the first sound, not with the play: it may have to buffer first', () => {
		const { engine, element } = withElement([0, 60]);
		engine.state = { ...engine.state, item: book, loading: true };
		element.dispatchEvent(new Event('play'));
		expect(engine.state).toMatchObject({ playing: true, loading: true });
		element.dispatchEvent(new Event('playing'));
		expect(engine.state.loading).toBe(false);
	});

	it('lasts until the book moves when WebKit says it plays without having the data', () => {
		const { engine, element } = withElement([0, 20]);
		const timeline = {
			files: [{ item: book, start: 0, duration: 100 }],
			chapters: [],
			duration: 100
		};
		engine.state = { ...engine.state, item: book, timeline, loading: true, position: 40 };
		(engine as unknown as Internals).fileIndex = 0;
		for (const event of ['play', 'playing', 'timeupdate']) element.dispatchEvent(new Event(event));
		// As it does once more when a stream runs dry.
		element.currentTime = 40.001;
		element.dispatchEvent(new Event('timeupdate'));
		expect(engine.state).toMatchObject({ playing: true, loading: true });
		element.currentTime = 40.2;
		element.dispatchEvent(new Event('timeupdate'));
		expect(engine.state.loading).toBe(false);
	});

	it('stays loading from the end of the load into the start, with no gap', async () => {
		const engine = new PlayerEngine();
		const audio = {
			readyState: 1,
			currentTime: 0,
			duration: 100,
			muted: false,
			playbackRate: 1,
			volume: 1,
			paused: true,
			load: vi.fn(),
			pause: vi.fn(),
			play: vi.fn(async () => undefined)
		};
		const internals = engine as unknown as Internals & {
			loadToken: number;
			sourceFor(item: LibraryItem): Promise<string>;
			loadFileAt(position: number, autoplay: boolean, token: number): Promise<void>;
			startLoaded(): Promise<void>;
		};
		internals.audio = audio;
		internals.fileIndex = -1;
		internals.sourceFor = async () => 'blob:book';
		const timeline = {
			files: [{ item: { ...book, relativePath: 'Dune.m4b' }, start: 0, duration: 100 }],
			chapters: [
				{ title: 'Dune', start: 0, duration: 100, chapterOffset: 0, fileIndex: 0, index: 0 }
			],
			duration: 100
		};
		engine.state = { ...engine.state, item: book, timeline, loading: true, pendingPlay: true };
		let atStart: object | null = null;
		internals.startLoaded = async () => void (atStart = engine.state);
		const seen: boolean[] = [];
		engine.onChange((s) => seen.push(s.loading && (s.playing || s.pendingPlay)));
		await internals.loadFileAt(0, true, internals.loadToken);
		expect(atStart).toMatchObject({ loading: true, playing: true });
		// Neither the wave nor the Pause button drops out.
		expect(seen).not.toContain(false);
	});

	it('ends the loading when storage is full, so the wave stops', async () => {
		const engine = new PlayerEngine();
		(engine as unknown as Internals).audio = {};
		engine.state = { ...engine.state, item: book, loading: true };
		await (engine as unknown as { startLoaded(): Promise<void> }).startLoaded();
		expect(engine.state).toMatchObject({ loading: false, storageFull: true });
	});

	it('ends the loading, with an error, when a seek before playing fails', async () => {
		files.storageCritical.mockResolvedValueOnce(false);
		const engine = new PlayerEngine();
		(engine as unknown as Internals).audio = {};
		const finished = { ...book, isFinished: true };
		engine.state = { ...engine.state, item: finished, position: 100, duration: 100, loading: true };
		// The restart's seek to the start fails (a file with no source offline).
		vi.spyOn(engine, 'seek').mockRejectedValue(new Error('No playable URL'));
		await (engine as unknown as { startLoaded(): Promise<void> }).startLoaded();
		expect(engine.state).toMatchObject({ loading: false, playing: false, error: 'playback' });
	});

	it("doesn't rewind the pressed book for the previous book's pause", async () => {
		const engine = new PlayerEngine();
		const internals = engine as unknown as Internals & {
			pausedAt: number | null;
			handOver(item: LibraryItem, autoplay: boolean): Promise<number>;
		};
		internals.audio = { pause: vi.fn() };
		internals.pausedAt = Date.now() - 60_000;
		vi.spyOn(engine, 'saveProgress').mockResolvedValue(undefined);
		engine.state = { ...engine.state, item: book };
		const pausedAt = internals.pausedAt;
		await internals.handOver({ ...book, uuid: 'b2', title: 'Emma' }, true);
		expect(internals.pausedAt).toBeNull();
		// If the pressed book fails, the book put back keeps its pause for smart rewind.
		const back = internals as unknown as {
			handoverSnapshot: unknown;
			restore(snap: unknown): void;
		};
		back.restore(back.handoverSnapshot);
		expect(internals.pausedAt).toBe(pausedAt);
	});
});
