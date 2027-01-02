import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, Tier, type LibraryItem } from '../types';
import type { StreamSource } from '../integrations/media-sync';

vi.mock('../storage/files', () => ({
	getFiles: async () => ({ storageCritical: async () => false })
}));
const streamSourceFor = vi.fn<(item: LibraryItem) => Promise<StreamSource>>();
vi.mock('../integrations/media-sync', () => ({ streamSourceFor }));
vi.mock('../integrations/progress', () => ({ onProgressSaved: vi.fn() }));
const appFetch = vi.fn<() => Promise<Response>>();
vi.mock('../net', () => ({ appFetch }));
vi.mock('../library/audio', () => ({
	audioUrl: async () => null,
	audioOpen: async () => null,
	audioExists: async () => false
}));
vi.mock('../library/repository', () => ({
	onLibraryChange: vi.fn(),
	onArtworkChange: vi.fn(),
	getItem: async () => null,
	putItem: vi.fn(),
	getArtwork: async () => null,
	// Two, so they don't read as the fallback for a file whose chapters weren't read.
	chaptersOf: async (bookUuid: string) =>
		[0, 1800].map((start, index) => ({ bookUuid, title: `${index}`, start, duration: 1800, index }))
}));
vi.mock('../auth/session', () => ({ loadAccount: async () => ({ id: 'a', tier: Tier.LITE }) }));
const freshRemoteURL = vi.fn<() => Promise<string | null>>();
const queueUpdate = vi.fn();
vi.mock('../sync/engine', () => ({
	freshRemoteURL,
	linkLasts: () => true,
	queueUpdate,
	renewLinks: vi.fn(),
	rollupAndQueue: vi.fn()
}));

const { PlayerEngine } = await import('./engine');
type Engine = InstanceType<typeof PlayerEngine>;

const link = (token: string, file = 1): StreamSource => ({
	kind: 'url',
	url: `https://abs.test/api/items/i1/file/${file}?token=${token}`,
	server: { id: 's1', name: 'Home' }
});
const jwt = (minutes: number) =>
	`h.${btoa(JSON.stringify({ exp: Date.now() / 1000 + minutes * 60 }))}.s`;
const expired: StreamSource = { kind: 'expired', server: { id: 's1', name: 'Home' } };
const away: StreamSource = { kind: 'missing', provider: 'audiobookshelf' };
const cloud = 'https://library.example/Ilium.mp3?Expires=9999999999';

/** An hour long, stopped at 1000 s, and streamed from a server: the cloud has no file of it. */
const ilium = {
	uuid: 'b1',
	type: ItemType.BOOK,
	title: 'Ilium',
	relativePath: 'Ilium.mp3',
	currentTime: 1000,
	duration: 3600,
	remoteURL: null,
	synced: false
} as LibraryItem;

/** A player with an element that, as browsers' do, breaks on a link that `opens` refuses. */
function player(opens: (link: string) => boolean = () => true) {
	const engine = new PlayerEngine();
	const internals = engine as unknown as {
		onMediaError(): Promise<void>;
		onEnded(): Promise<void>;
		onTimeUpdate(): void;
	};
	const audio = {
		src: '',
		error: null as { code: number } | null,
		readyState: 1,
		currentTime: 0,
		buffered: { length: 0 },
		load: vi.fn(() => {
			audio.error = opens(audio.src) ? null : { code: 4 };
			if (audio.error) void internals.onMediaError();
		}),
		play: vi.fn(async () => undefined),
		pause: vi.fn(),
		removeAttribute: vi.fn()
	};
	Object.assign(engine, { audio });
	return { engine, internals, audio };
}

beforeEach(() => {
	vi.stubGlobal('window', { setInterval: vi.fn(() => 7), clearInterval: vi.fn() });
	streamSourceFor.mockReset().mockResolvedValue(link('now'));
	freshRemoteURL.mockReset().mockResolvedValue(null);
	appFetch.mockReset();
	queueUpdate.mockReset();
});
afterEach(() => void vi.unstubAllGlobals());

describe('pressing a book streamed from a media server', () => {
	it('says its sign-in ended, and to which server to sign in again', async () => {
		streamSourceFor.mockResolvedValue(expired);
		const { engine, audio } = player();
		await engine.load(ilium, { autoplay: true });
		expect(engine.state.problem).toMatchObject({
			reason: 'server_expired',
			detail: 'Home',
			serverId: 's1'
		});
		expect(audio.play).not.toHaveBeenCalled();
	});

	it('plays its cloud copy instead, when it has one', async () => {
		streamSourceFor.mockResolvedValue(expired);
		freshRemoteURL.mockResolvedValue(cloud);
		const { engine, audio } = player();
		await engine.load({ ...ilium, synced: true }, { autoplay: true });
		expect(audio).toMatchObject({ src: cloud, currentTime: 1000 });
		expect(engine.state).toMatchObject({ playing: true, problem: null });
	});

	it("says it's refused, not to sign in, when this user can't open it (403)", async () => {
		streamSourceFor.mockResolvedValue({ kind: 'refused', status: 403 });
		const { engine } = player();
		await engine.load(ilium, { autoplay: true });
		expect(engine.state.problem).toMatchObject({ reason: 'refused', detail: '403' });
		expect(engine.state.problem?.serverId).toBeUndefined();
	});
});

describe('a message about a server', () => {
	const inSeries = [1, 2].map((n) => ({ ...ilium, uuid: `s${n}` }));

	it("isn't followed by the next book's, likely on the same server", async () => {
		streamSourceFor.mockResolvedValue(expired);
		const { engine } = player();
		Object.assign(engine, { siblings: inSeries });
		await engine.load(inSeries[0], { autoplay: true, siblings: inSeries, continuing: true });
		expect(engine.state.problem).toMatchObject({ reason: 'server_expired', skipped: false });
		await engine.dismissProblem();
		expect(engine.state.problem).toBeNull();
	});

	it('remembers the list the book was pressed in, when another one was playing', async () => {
		const { engine } = player();
		await engine.load(ilium, { autoplay: true, siblings: [ilium] });
		streamSourceFor.mockResolvedValue(expired);
		await engine.load(inSeries[0], { autoplay: true, siblings: inSeries });
		expect(engine.state).toMatchObject({ item: { uuid: 'b1' }, hasNext: false });
		expect(engine.state.problem?.siblings).toEqual(inSeries);
	});

	it("doesn't save a book that was only opened as played now", async () => {
		streamSourceFor.mockResolvedValue(expired);
		const { engine } = player();
		await engine.load({ ...ilium, synced: true }, { silent: true });
		expect(engine.state.problem).toMatchObject({ reason: 'server_expired' });
		expect(queueUpdate).not.toHaveBeenCalled();
	});
});

describe('a book that plays from a media server', () => {
	/** Playing at 1000 s; from now on the server answers `next`, and the token it plays with is over. */
	async function playing(next: StreamSource, status: number) {
		let over = false;
		const p = player((l) => !over || l.includes('=new'));
		await p.engine.load(ilium, { autoplay: true });
		Object.assign(p.engine, { playedThisLoad: true });
		over = true;
		streamSourceFor.mockResolvedValue(next);
		appFetch.mockImplementation(async () => new Response(null, { status }));
		return p;
	}

	it('goes on from a new link each time its token runs out, an hour apart', async () => {
		const { engine, internals, audio } = await playing(link('new'), 401);
		await internals.onMediaError();
		expect(audio).toMatchObject({ src: expect.stringContaining('=new'), currentTime: 1000 });
		audio.currentTime = 3500;
		internals.onTimeUpdate();
		await internals.onMediaError();
		expect(audio).toMatchObject({ currentTime: 3500 });
		expect(engine.state).toMatchObject({ playing: true, problem: null });
	});

	it('gets a new link before a jump once its token is about to run out, not after it fails', async () => {
		streamSourceFor.mockResolvedValue(link(jwt(30)));
		const { engine, audio } = player();
		await engine.load(ilium, { autoplay: true });
		const loads = audio.load.mock.calls.length;
		await engine.seek(2000);
		expect(audio.load).toHaveBeenCalledTimes(loads);

		const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 26 * 60_000);
		streamSourceFor.mockResolvedValue(link('new'));
		await engine.seek(3000);
		later.mockRestore();
		expect(audio).toMatchObject({ src: expect.stringContaining('=new'), currentTime: 3000 });
		expect(engine.state).toMatchObject({ playing: true, problem: null });
	});

	it.each([
		['on Lite: no cloud link', expired, null, 401],
		['on Pro: a cloud link with no file behind it', expired, cloud, 403],
		['on Jellyfin: only the stream says so', link('now'), null, 401]
	])('asks to sign in again once its sign-in ends, %s', async (_, next, cloudLink, status) => {
		const { engine, internals } = await playing(next, status);
		freshRemoteURL.mockResolvedValue(cloudLink);
		await internals.onMediaError();
		expect(engine.state.problem).toMatchObject({ reason: 'server_expired', serverId: 's1' });
	});

	it("doesn't ask when the server only refuses the file (403)", async () => {
		const { engine, internals } = await playing(link('now'), 403);
		await internals.onMediaError();
		expect(engine.state.problem).toMatchObject({ reason: 'refused', detail: '403' });
	});

	it('plays from its place once signed in again', async () => {
		const { engine, internals, audio } = await playing(expired, 401);
		await internals.onMediaError();
		const { item } = engine.state.problem!;
		streamSourceFor.mockResolvedValue(link('new'));
		engine.clearProblem();
		await engine.load(item, { autoplay: true });
		expect(audio).toMatchObject({ src: expect.stringContaining('=new'), currentTime: 1000 });
		expect(engine.state).toMatchObject({ playing: true, problem: null });
	});
});

describe('a book that plays on in Safari while its token runs out', () => {
	const settled = () => new Promise((r) => setTimeout(r));
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.stubGlobal('navigator', { vendor: 'Apple Computer, Inc.' });
	});
	afterEach(() => void vi.useRealTimers());

	/** Playing at 1000 s, with 4 minutes left on the token of its link. The server has a new one. */
	async function playing(from = link(jwt(4))) {
		streamSourceFor.mockResolvedValue(from);
		const p = player();
		await p.engine.load(ilium, { autoplay: true });
		streamSourceFor.mockReset().mockResolvedValue(link(jwt(60)));
		p.audio.load.mockClear();
		/** The book has come to `position`. Its link is looked at every 10 seconds. */
		const reaches = (position: number, seconds = 11) => {
			vi.setSystemTime(Date.now() + seconds * 1000);
			p.audio.currentTime = position;
			p.internals.onTimeUpdate();
			return settled();
		};
		return { ...p, first: p.audio.src, reaches };
	}
	/** The server takes its time: call what this returns for its answer. */
	function slowAnswer() {
		let answer!: (s: StreamSource) => void;
		streamSourceFor.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		return () => (answer(link(jwt(60))), settled());
	}

	it('gets a new link once, and goes on from the place it has reached by then', async () => {
		const { engine, audio, first, reaches } = await playing();
		const answer = slowAnswer();
		await reaches(1011);
		await reaches(1015, 4);
		expect(audio).toMatchObject({ src: first, currentTime: 1015 });
		await answer();
		expect(audio.src).not.toBe(first);
		expect(audio.currentTime).toBe(1015);
		expect(engine.state).toMatchObject({ playing: true, problem: null });
		await reaches(1026);
		expect(audio.load).toHaveBeenCalledOnce();
	});

	it('plays on when its server is away, and asks again in 10 seconds', async () => {
		const { audio, first, reaches } = await playing();
		streamSourceFor.mockResolvedValue(away);
		freshRemoteURL.mockResolvedValue(cloud);
		await reaches(1011);
		expect(audio).toMatchObject({ src: first, currentTime: 1011 });
		streamSourceFor.mockResolvedValue(link(jwt(60)));
		await reaches(1022);
		expect(audio.load).toHaveBeenCalledOnce();
	});

	it("isn't loaded over and over when the clock is an hour ahead: every token seems over", async () => {
		const { audio, reaches } = await playing();
		streamSourceFor.mockImplementation(async () => link(jwt(0)));
		await reaches(1011);
		await reaches(1022);
		expect(audio.load).not.toHaveBeenCalled();
	});

	it.each<[string, () => StreamSource, (audio: object) => void]>([
		['a link that lasts', () => link(jwt(30)), () => undefined],
		['a link that never ends', () => link('legacy'), () => undefined],
		[
			'a file that has loaded to its end',
			() => link(jwt(4)),
			(audio) =>
				Object.assign(audio, {
					duration: 3600,
					buffered: { length: 1, start: () => 900, end: () => 3600 }
				})
		],
		[
			'other browsers: they ask an ended link once',
			() => link(jwt(4)),
			() => vi.stubGlobal('navigator', { vendor: 'Google Inc.' })
		]
	])('leaves alone %s', async (_, from, given) => {
		const { audio, reaches } = await playing(from());
		given(audio);
		await reaches(1011);
		expect(streamSourceFor).not.toHaveBeenCalled();
	});

	it.each([
		['a pause', (e: Engine) => e.pause(), 1011, 0],
		['a jump, which gets one by itself', (e: Engine) => e.seek(2000), 2000, 1],
		['another book', (e: Engine) => e.load({ ...ilium, uuid: 'b2' }, { autoplay: true }), 1000, 1]
	])('leaves it to %s, pressed while the server is asked', async (_, press, place, loads) => {
		const { engine, audio, reaches } = await playing();
		const answer = slowAnswer();
		await reaches(1011);
		const pressed = press(engine);
		await answer();
		await pressed;
		expect(engine.state.position).toBe(place);
		expect(audio.load).toHaveBeenCalledTimes(loads);
	});
});

describe('a bound book moving on to a file its server refuses', () => {
	/** Playing the first of its two hour-long files, at 1000 s. */
	async function playingFirst() {
		const p = player();
		await p.engine.load(ilium, { autoplay: true });
		Object.assign(p.engine, { playedThisLoad: true });
		const file = (n: number) => ({ ...ilium, uuid: `f${n}`, relativePath: `Ilium/${n}.mp3` });
		p.engine.state = {
			...p.engine.state,
			duration: 7200,
			timeline: {
				files: [
					{ item: file(1), start: 0, duration: 3600 },
					{ item: file(2), start: 3600, duration: 3600 }
				],
				chapters: [],
				duration: 7200
			}
		};
		p.audio.play.mockClear();
		streamSourceFor.mockResolvedValue(expired);
		return p;
	}

	it('asks to sign in again after a jump, and keeps the place jumped to', async () => {
		const { engine, audio } = await playingFirst();
		await engine.seek(5000);
		expect(engine.state.problem).toMatchObject({
			reason: 'server_expired',
			serverId: 's1',
			file: { uuid: 'f2' },
			item: { currentTime: 5000 }
		});
		expect(engine.state.playing).toBe(false);
		expect(audio.play).not.toHaveBeenCalled();
	});

	it('asks to sign in again when the file before it ends', async () => {
		const { engine, internals, audio } = await playingFirst();
		engine.state = { ...engine.state, position: 3600 };
		await internals.onEnded();
		expect(engine.state.problem).toMatchObject({ reason: 'server_expired', file: { uuid: 'f2' } });
		expect(audio.play).not.toHaveBeenCalled();
	});

	it('plays nothing behind the message when a next book waits, even pressing Play', async () => {
		const { engine, audio } = await playingFirst();
		streamSourceFor.mockResolvedValue({ kind: 'refused', status: 403 });
		Object.assign(engine, { siblings: [ilium, { ...ilium, uuid: 'b2' }], advanceOnFailure: true });
		await engine.seek(5000);
		expect(engine.state).toMatchObject({ playing: false, problem: { skipped: true } });
		// The file it was in would start over, and its start be saved as the place.
		await engine.play();
		expect(audio.play).not.toHaveBeenCalled();
		expect(queueUpdate.mock.lastCall?.[0]).toMatchObject({ currentTime: 5000 });
	});

	it('plays nothing behind the message when a finished one starts over', async () => {
		const { engine, audio } = await playingFirst();
		const item = { ...ilium, isFinished: true };
		engine.state = { ...engine.state, item, position: 7200, playing: false };
		Object.assign(engine, { fileIndex: 1 });
		await engine.play();
		expect(engine.state).toMatchObject({ playing: false, problem: { file: { uuid: 'f1' } } });
		expect(audio.play).not.toHaveBeenCalled();
	});

	it('stays loaded, to try again, when the server is only away', async () => {
		const { engine } = await playingFirst();
		streamSourceFor.mockResolvedValue(away);
		await expect(engine.seek(5000)).rejects.toThrow('No playable URL');
		expect(engine.state).toMatchObject({ problem: null, item: { uuid: 'b1' } });
	});
});
