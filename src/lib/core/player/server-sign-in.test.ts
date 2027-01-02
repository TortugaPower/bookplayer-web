import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, Tier, type LibraryItem } from '../types';
import type { StreamSource } from '../integrations/media-sync';

vi.mock('../storage/files', () => ({
	getFiles: async () => ({ storageCritical: async () => false })
}));
const streamSourceFor = vi.fn<(item: LibraryItem, away?: Set<string>) => Promise<StreamSource>>();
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

const link = (token: string, file = 1): StreamSource => ({
	kind: 'url',
	url: `https://abs.test/api/items/i1/file/${file}?token=${token}`,
	server: { id: 's1', name: 'Home' }
});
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

/** The server can't be reached. Counts the times that is waited for: not when it's known already. */
function serverAway() {
	const waits = { times: 0 };
	streamSourceFor.mockImplementation(async (_, known) => {
		if (!known?.has('s1')) waits.times++;
		known?.add('s1');
		return away;
	});
	return waits;
}

describe('a server that is away', () => {
	it('is waited for once before the cloud copy plays, and asked again by the next play', async () => {
		const waits = serverAway();
		freshRemoteURL.mockResolvedValue(cloud);
		const { engine, audio } = player();
		const uploaded = { ...ilium, synced: true };
		await engine.load(uploaded, { autoplay: true });
		expect(audio.src).toBe(cloud);
		expect(waits.times).toBe(1);

		await engine.load(uploaded, { autoplay: true });
		expect(waits.times).toBe(2);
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
		const jwt = (minutes: number) =>
			`h.${btoa(JSON.stringify({ exp: Date.now() / 1000 + minutes * 60 }))}.s`;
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

	/** It was away as the book loaded, and is back now. */
	const isBack = async (_: LibraryItem, known?: Set<string>) =>
		known?.has('s1') ? away : link('back');

	it("asks it again when it was away as the book loaded, and the cloud hasn't the file", async () => {
		const { engine, audio } = await playingFirst();
		Object.assign(engine, { away: new Set(['s1']) });
		const waits = serverAway();
		await expect(engine.seek(5000)).rejects.toThrow('No playable URL');
		expect(waits.times).toBe(1);
		streamSourceFor.mockImplementation(isBack);
		await engine.seek(5000);
		expect(audio.src).toContain('=back');
	});

	it.each([
		['has no link for it', () => Promise.resolve(null)],
		['is away too', () => Promise.reject(new Error('HTTP 503'))]
	])('goes on by itself to the next file when the cloud %s but it is back', async (_, cloud) => {
		const { engine, internals, audio } = await playingFirst();
		Object.assign(engine, { away: new Set(['s1']) });
		streamSourceFor.mockImplementation(isBack);
		freshRemoteURL.mockImplementation(cloud);
		engine.state = { ...engine.state, position: 3600 };
		await internals.onEnded();
		expect(audio.src).toContain('=back');
		expect(engine.state).toMatchObject({ playing: true, problem: null, error: null });
	});

	it('asks it again on the next try, when it was there as the book loaded', async () => {
		const { engine, audio } = await playingFirst();
		const waits = serverAway();
		await expect(engine.seek(5000)).rejects.toThrow('No playable URL');
		// Once for a link, and once to tell a refusal from being away.
		expect(waits.times).toBe(2);
		streamSourceFor.mockImplementation(isBack);
		await engine.seek(5000);
		expect(audio.src).toContain('=back');
	});
});
