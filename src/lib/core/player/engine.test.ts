import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, Tier, type LibraryItem } from '../types';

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
// The real one, unless a test says whose account it is.
const loadAccount = vi.fn<() => Promise<unknown>>();
vi.mock('../auth/session', async (original) => {
	const real = await original<typeof import('../auth/session')>();
	loadAccount.mockImplementation(real.loadAccount);
	return { ...real, loadAccount };
});
// Nothing stored here: every book streams.
vi.mock('../library/audio', () => ({
	audioUrl: async () => null,
	audioOpen: async () => null,
	audioExists: async () => false
}));

const { PlayerEngine } = await import('./engine');

const book = { uuid: 'b1', type: ItemType.BOOK, title: 'Dune' } as LibraryItem;

/** The engine's private fields that decide whether play() reloads. */
type Internals = { audio: unknown; fileIndex: number };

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
			expect(load).toHaveBeenCalledWith(elsewhere, { silent: true, adopting: true });
			expect(files.storageCritical).toHaveBeenCalledTimes(1);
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
			autoplay: boolean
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

describe('a cloud file that is not there (HTTP 404)', () => {
	type Failing = {
		remoteSource: string | null;
		resignedFor: string | null;
		onMediaError(): Promise<void>;
	};
	const streamed = { uuid: 'b4', type: ItemType.BOOK, title: 'Walking Disaster' } as LibraryItem;

	function failOnCloud() {
		const engine = new PlayerEngine();
		engine.state = { ...engine.state, item: streamed };
		const internals = engine as unknown as Failing;
		internals.remoteSource = 'https://cloud.example/file.m4b';
		// Already signed again: straight to finding out why.
		internals.resignedFor = streamed.uuid;
		return engine;
	}

	it('asks to connect the server a book streams from on another device: it was never uploaded', async () => {
		streamSourceFor.mockResolvedValueOnce({ kind: 'missing', provider: 'audiobookshelf' });
		const engine = failOnCloud();
		await (engine as unknown as Failing).onMediaError();
		expect(engine.state.problem?.reason).toBe('server_missing');
		expect(engine.state.problem?.detail).toBe('audiobookshelf');
	});

	it('still reports the 404 when the server check fails', async () => {
		streamSourceFor.mockRejectedValueOnce(new Error('store closed'));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const engine = failOnCloud();
		await (engine as unknown as Failing).onMediaError();
		expect(engine.state.problem?.reason).toBe('refused');
		expect(engine.state.problem?.detail).toBe('404');
		warn.mockRestore();
	});

	it('says the server refused it for a book with no media server', async () => {
		streamSourceFor.mockResolvedValueOnce({ kind: 'none' });
		const engine = failOnCloud();
		await (engine as unknown as Failing).onMediaError();
		expect(engine.state.problem?.reason).toBe('refused');
		expect(engine.state.problem?.detail).toBe('404');
	});
});

describe('a stream whose link stopped working (a media server token past its hour)', () => {
	type Retrying = {
		audio: unknown;
		remoteSource: string | null;
		onMediaError(): Promise<void>;
	};
	const streamed = { uuid: 'b5', type: ItemType.BOOK, title: 'Hyperion' } as LibraryItem;
	const old = 'https://abs.test/api/items/i1/file/7?token=old';
	const fresh = 'https://abs.test/api/items/i1/file/7?token=new';

	function failMidway() {
		const engine = new PlayerEngine();
		engine.state = { ...engine.state, item: streamed, position: 1234, playing: false };
		const audio = {
			src: old,
			readyState: 1,
			currentTime: 0,
			duration: 5000,
			error: { code: 2 },
			load: vi.fn(),
			play: vi.fn(async () => {}),
			pause: vi.fn(),
			removeAttribute: vi.fn(),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn()
		};
		const internals = engine as unknown as Retrying;
		internals.audio = audio;
		internals.remoteSource = old;
		return { engine, audio, internals };
	}

	it('builds the link again with a current token and goes back to where it was, once', async () => {
		const { engine, audio, internals } = failMidway();
		streamSourceFor.mockResolvedValueOnce({ kind: 'url', url: fresh } as never);
		await internals.onMediaError();
		expect(audio.src).toBe(fresh);
		expect(audio.load).toHaveBeenCalledTimes(1);
		expect(audio.currentTime).toBe(1234);
		expect(engine.state.problem).toBeNull();

		// Failing again right away: shown, not retried.
		await internals.onMediaError();
		expect(audio.load).toHaveBeenCalledTimes(1);
		expect(engine.state.problem?.reason).toBe('refused');
	});

	it('goes on at the same speed, and with the sleep countdown running', async () => {
		const timers = { setInterval: vi.fn(() => 1), clearInterval: vi.fn() };
		vi.stubGlobal('window', timers);
		const { engine, audio, internals } = failMidway();
		engine.state = { ...engine.state, playing: true, speed: 1.5 };
		streamSourceFor.mockResolvedValueOnce({ kind: 'url', url: fresh } as never);
		await internals.onMediaError();
		expect((audio as unknown as { playbackRate: number }).playbackRate).toBe(1.5);
		expect(audio.play).toHaveBeenCalledTimes(1);
		expect(timers.setInterval).toHaveBeenCalled();
		vi.unstubAllGlobals();
	});

	it('leaves a seek into another file, made while the link was being rebuilt, alone', async () => {
		const { audio, internals } = failMidway();
		const files = internals as unknown as { fileIndex: number };
		files.fileIndex = 0;
		let answer: (s: unknown) => void = () => undefined;
		streamSourceFor.mockClear();
		streamSourceFor.mockReturnValueOnce(new Promise((r) => (answer = r)) as never);
		const failing = internals.onMediaError();
		await vi.waitFor(() => expect(streamSourceFor).toHaveBeenCalled());
		// A seek loads another file of the book meanwhile.
		files.fileIndex = 1;
		audio.src = 'https://abs.test/api/items/i1/file/8?token=new';
		answer({ kind: 'url', url: fresh });
		await failing;
		expect(audio.src).toBe('https://abs.test/api/items/i1/file/8?token=new');
		expect(audio.load).not.toHaveBeenCalled();
	});

	it('holds the position while the new link seeks back: load() puts it at 0 first', async () => {
		const { internals } = failMidway();
		const seeking = internals as unknown as {
			seekingTo: number | null;
			seekElement(t: number): Promise<void>;
		};
		let during: number | null = null;
		vi.spyOn(seeking, 'seekElement').mockImplementation(async () => {
			during = seeking.seekingTo;
		});
		streamSourceFor.mockResolvedValueOnce({ kind: 'url', url: fresh } as never);
		await internals.onMediaError();
		// A timeupdate meanwhile is ignored, as during any seek.
		expect(during).toBe(1234);
		expect(seeking.seekingTo).toBeNull();
	});

	it('stays paused when paused while the link was being rebuilt', async () => {
		const { engine, audio, internals } = failMidway();
		engine.state = { ...engine.state, playing: true };
		let answer: (s: unknown) => void = () => undefined;
		streamSourceFor.mockClear();
		streamSourceFor.mockReturnValueOnce(new Promise((r) => (answer = r)) as never);
		const failing = internals.onMediaError();
		await vi.waitFor(() => expect(streamSourceFor).toHaveBeenCalled());
		engine.state = { ...engine.state, playing: false };
		answer({ kind: 'url', url: fresh });
		await failing;
		expect(audio.src).toBe(fresh);
		expect(audio.play).not.toHaveBeenCalled();
	});

	it('retries again once it has played well past the failure, not when it resumes at the same spot', async () => {
		const { engine, audio, internals } = failMidway();
		const playing = internals as unknown as {
			fileIndex: number;
			onTimeUpdate(): void;
		};
		engine.state = {
			...engine.state,
			timeline: { files: [{ start: 0, duration: 5000 }], chapters: [] } as never
		};
		playing.fileIndex = 0;
		streamSourceFor.mockResolvedValue({ kind: 'url', url: fresh } as never);
		await internals.onMediaError();
		expect(audio.load).toHaveBeenCalledTimes(1);

		// Resumed, a few seconds on: still the same trouble.
		audio.currentTime = 1240;
		playing.onTimeUpdate();
		// An hour later, far past it: the token lapsed again.
		audio.currentTime = 1234 + 31;
		playing.onTimeUpdate();
		engine.state = { ...engine.state, position: 4800 };
		await internals.onMediaError();
		expect(audio.load).toHaveBeenCalledTimes(2);
		expect(engine.state.problem).toBeNull();
		streamSourceFor.mockReset();
		streamSourceFor.mockResolvedValue({ kind: 'none' });
	});
});

describe('a book whose server refused its sign-in', () => {
	const streamed = {
		uuid: 'b6',
		type: ItemType.BOOK,
		title: 'Ilium',
		currentTime: 0,
		duration: 100
	} as LibraryItem;
	const expired = { kind: 'expired', provider: 'audiobookshelf', serverId: 's1' } as never;
	type Loading = { chaptersFor(f: LibraryItem): Promise<unknown> };

	/** `loading`: it loads, on a Lite account. */
	function idle(loading = false) {
		if (loading) loadAccount.mockResolvedValueOnce({ tier: Tier.LITE });
		const engine = new PlayerEngine();
		engine.state = { ...engine.state, item: streamed };
		return engine;
	}

	it('asks to sign in again to that server when there is no cloud copy', async () => {
		streamSourceFor.mockResolvedValueOnce(expired);
		const engine = idle(true);
		await engine.load(streamed);
		expect(engine.state.problem).toMatchObject({
			reason: 'server_expired',
			detail: 'audiobookshelf',
			serverId: 's1'
		});
	});

	it('plays the cloud copy when there is one, and says nothing', async () => {
		streamSourceFor.mockResolvedValueOnce(expired);
		const engine = idle(true);
		// Stops the load where it goes on to play.
		const chapters = vi
			.spyOn(engine as unknown as Loading, 'chaptersFor')
			.mockReturnValue(new Promise(() => {}));
		void engine.load({ ...streamed, synced: true });
		await vi.waitFor(() => expect(chapters).toHaveBeenCalled());
		expect(engine.state.problem).toBeNull();
	});

	it('says so when the stream is refused (401) once playing, after the refresh gave up', async () => {
		const engine = idle();
		const internals = engine as unknown as {
			remoteSource: string | null;
			resignedFor: string | null;
			onMediaError(): Promise<void>;
		};
		internals.remoteSource = 'https://abs.test/api/items/i1/file/7?token=old';
		internals.resignedFor = streamed.uuid;
		appFetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
		streamSourceFor.mockResolvedValueOnce(expired);
		await internals.onMediaError();
		expect(engine.state.problem).toMatchObject({ reason: 'server_expired', serverId: 's1' });
	});

	it("plays the new link when the refused one's token has been refreshed since", async () => {
		const engine = idle();
		const audio = {
			src: '',
			readyState: 1,
			currentTime: 0,
			duration: 5000,
			load: vi.fn(),
			play: vi.fn(async () => {}),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn()
		};
		const internals = engine as unknown as {
			audio: unknown;
			remoteSource: string | null;
			resignedFor: string | null;
			onMediaError(): Promise<void>;
		};
		internals.audio = audio;
		internals.remoteSource = 'https://abs.test/api/items/i1/file/7?token=old';
		internals.resignedFor = streamed.uuid;
		engine.state = { ...engine.state, position: 50 };
		appFetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
		const fresh = 'https://abs.test/api/items/i1/file/7?token=new';
		streamSourceFor.mockResolvedValueOnce({ kind: 'url', url: fresh, serverId: 's1' } as never);
		await internals.onMediaError();
		expect(audio.src).toBe(fresh);
		expect(audio.currentTime).toBe(50);
		expect(engine.state.problem).toBeNull();
	});

	it('leaves a book chosen while it looked into the failure alone', async () => {
		const engine = idle();
		const audio = { src: 'https://new.book/file', load: vi.fn() };
		const internals = engine as unknown as {
			audio: unknown;
			remoteSource: string | null;
			resignedFor: string | null;
			loadToken: number;
			onMediaError(): Promise<void>;
		};
		internals.audio = audio;
		internals.remoteSource = 'https://abs.test/api/items/i1/file/7?token=old';
		internals.resignedFor = streamed.uuid;
		appFetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
		let answer: (s: unknown) => void = () => undefined;
		streamSourceFor.mockClear();
		streamSourceFor.mockReturnValueOnce(new Promise((r) => (answer = r)) as never);
		const failing = internals.onMediaError();
		await vi.waitFor(() => expect(streamSourceFor).toHaveBeenCalled());
		// Another book loads meanwhile.
		internals.loadToken++;
		answer({ kind: 'url', url: 'https://abs.test/api/items/i1/file/7?token=new', serverId: 's1' });
		await failing;
		expect(audio.src).toBe('https://new.book/file');
		expect(audio.load).not.toHaveBeenCalled();
		expect(engine.state.problem).toBeNull();
	});

	it('a book this account may not open (403) is refused, not a sign-in to ask for', async () => {
		streamSourceFor.mockResolvedValueOnce({
			kind: 'refused',
			provider: 'audiobookshelf',
			status: 403
		} as never);
		const engine = idle(true);
		await engine.load(streamed);
		expect(engine.state.problem).toMatchObject({ reason: 'refused', detail: '403' });
	});

	describe('found when a bound book moves to its next file', () => {
		const part1 = { ...streamed, uuid: 'p1', title: 'Ilium 1' } as LibraryItem;
		const part2 = { ...streamed, uuid: 'p2', title: 'Ilium 2' } as LibraryItem;
		function onFirstFile() {
			const engine = idle();
			engine.state = {
				...engine.state,
				playing: true,
				duration: 200,
				timeline: {
					files: [
						{ item: part1, start: 0, duration: 100 },
						{ item: part2, start: 100, duration: 100 }
					],
					chapters: []
				} as never
			};
			const audio = {
				src: 'https://abs.test/1',
				readyState: 1,
				currentTime: 0,
				load: vi.fn(),
				play: vi.fn(async () => {}),
				pause: vi.fn(),
				removeAttribute: vi.fn(),
				addEventListener: vi.fn(),
				removeEventListener: vi.fn()
			};
			const internals = engine as unknown as {
				audio: unknown;
				fileIndex: number;
				seekingTo: number | null;
				onEnded(): Promise<void>;
			};
			internals.audio = audio;
			internals.fileIndex = 0;
			return { engine, audio, internals };
		}

		it('asks to sign in again when the first file ends', async () => {
			const { engine, audio, internals } = onFirstFile();
			streamSourceFor.mockResolvedValueOnce(expired);
			await internals.onEnded();
			expect(engine.state.problem).toMatchObject({
				reason: 'server_expired',
				serverId: 's1',
				file: { uuid: 'p2' }
			});
			expect(audio.load).not.toHaveBeenCalled();
		});

		it('keeps the book loaded, to try again, when its server is only unreachable', async () => {
			const { engine, audio } = onFirstFile();
			streamSourceFor.mockResolvedValueOnce({ kind: 'missing', provider: 'audiobookshelf' });
			await expect(engine.seek(150)).rejects.toThrow();
			expect(engine.state.problem).toBeNull();
			expect(engine.state.item?.uuid).toBe(streamed.uuid);
			expect(audio.src).toBe('https://abs.test/1');
		});

		it("doesn't start the old file behind the problem when a finished book starts over", async () => {
			const { engine, audio, internals } = onFirstFile();
			const finished = { ...streamed, isFinished: true } as LibraryItem;
			engine.state = { ...engine.state, item: finished, position: 200, playing: false };
			internals.fileIndex = 1;
			files.storageCritical.mockResolvedValueOnce(false);
			streamSourceFor.mockResolvedValueOnce(expired);
			await (engine as unknown as { startLoaded(): Promise<void> }).startLoaded();
			expect(engine.state.problem).toMatchObject({
				reason: 'server_expired',
				file: { uuid: 'p1' }
			});
			expect(audio.play).not.toHaveBeenCalled();
		});

		it('asks to sign in again after a seek into it, and positions go on updating', async () => {
			const { engine, internals } = onFirstFile();
			streamSourceFor.mockResolvedValueOnce(expired);
			await engine.seek(150);
			expect(engine.state.problem).toMatchObject({ reason: 'server_expired', serverId: 's1' });
			expect(internals.seekingTo).toBeNull();
		});
	});

	it('signed in again, loads the book again from its saved spot, to play', async () => {
		const engine = idle();
		const load = vi.spyOn(engine, 'load').mockResolvedValue(undefined);
		const saved = { ...streamed, currentTime: 321 };
		engine.state = {
			...engine.state,
			problem: {
				item: saved,
				file: saved,
				reason: 'server_expired',
				serverId: 's1',
				skipped: false
			}
		};
		const folder = [saved, { ...book, uuid: 'b7' }];
		(engine as unknown as { problemSiblings: LibraryItem[] }).problemSiblings = folder;
		await engine.retryAfterSignIn(saved);
		expect(engine.state.problem).toBeNull();
		// In the list it was loaded with, not the one put back after it failed.
		expect(load).toHaveBeenCalledWith(saved, { autoplay: true, siblings: folder });
	});
});

describe('leaving a book (another book loads, the tab closes)', () => {
	it('saves it while it plays', async () => {
		const engine = new PlayerEngine();
		const save = vi.spyOn(engine, 'saveProgress').mockResolvedValue(undefined);
		engine.state = { ...engine.state, item: book, playing: true };
		await engine.saveBeforeLeaving();
		expect(save).toHaveBeenCalledWith(true);
	});

	it('pausing saves only a book that was playing', async () => {
		const engine = new PlayerEngine();
		const save = vi.spyOn(engine, 'saveProgress').mockResolvedValue(undefined);
		(engine as unknown as Internals).audio = { pause: vi.fn() };
		engine.state = { ...engine.state, item: book, playing: false };
		await engine.pause();
		expect(save).not.toHaveBeenCalled();
		engine.state = { ...engine.state, playing: true };
		await engine.pause();
		expect(save).toHaveBeenCalledWith(true);
	});

	it('saves the spot when the browser pauses it on its own (headphones gone)', async () => {
		const engine = new PlayerEngine();
		const save = vi.spyOn(engine, 'saveProgress').mockResolvedValue(undefined);
		const elementPaused = () => (engine as unknown as { onElementPause(): void }).onElementPause();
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

describe('the loading wave through a switch', () => {
	/** An engine whose media element is a stand-in that events can be fired on. */
	function withElement() {
		const element = Object.assign(new EventTarget(), {
			setAttribute: () => undefined,
			paused: true
		});
		vi.stubGlobal('document', { createElement: () => element });
		const engine = new PlayerEngine();
		void engine.media;
		vi.unstubAllGlobals();
		return { engine, element };
	}

	it('keeps loading while a pressed book loads to play, whatever the early start fires', () => {
		const { engine, element } = withElement();
		engine.state = { ...engine.state, item: book, loading: true, pendingPlay: true };
		element.dispatchEvent(new Event('play'));
		element.dispatchEvent(new Event('playing'));
		expect(engine.state.loading).toBe(true);
	});

	it('lets play and playing end the loading otherwise (a resume, buffering)', () => {
		const { engine, element } = withElement();
		engine.state = { ...engine.state, item: book, loading: true, pendingPlay: false };
		element.dispatchEvent(new Event('playing'));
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
		let loadingAtStart: boolean | null = null;
		internals.startLoaded = async () => void (loadingAtStart = engine.state.loading);
		const seen: boolean[] = [];
		engine.onChange((s) => seen.push(s.loading));
		await internals.loadFileAt(0, true, internals.loadToken);
		expect(loadingAtStart).toBe(true);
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
