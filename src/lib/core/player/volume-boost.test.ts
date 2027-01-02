import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateSettings } from '../settings';
import { ItemType, type LibraryItem } from '../types';

const files = {
	exists: vi.fn(async () => false),
	playbackUrl: async () => 'media://localhost/b1',
	releaseUrl: vi.fn()
};
vi.mock('../storage/files', () => ({ getFiles: async () => files }));
const streamSourceFor = vi.fn(async (): Promise<object> => ({ kind: 'none' }));
vi.mock('../integrations/media-sync', () => ({ streamSourceFor }));
vi.mock('../library/repository', async (original) => ({
	...(await original<object>()),
	getItem: async () => undefined
}));

const { PlayerEngine } = await import('./engine');

/** +10 dB, as a factor. */
const BOOST = 3.162;

/** A media element; `told` is what it hears, in order. */
class MediaElement extends EventTarget {
	told: string[] = [];
	readyState = 4;
	duration = 100;
	currentTime = 0;
	setAttribute = vi.fn();
	removeAttribute = (name: string) => void this.told.push(`no ${name}`);
	load = () => void this.told.push('load');
	replaceWith = (next: object) => void this.told.push(next === this ? 'itself' : 'replaced');
	#volume = 1;
	get volume() {
		return this.#volume;
	}
	set volume(v: number) {
		this.told.push(`volume ${(this.#volume = v)}`);
	}
	set src(url: string) {
		this.told.push(`src ${new URL(url).host}`);
	}
	#crossOrigin: string | null = null;
	get crossOrigin() {
		return this.#crossOrigin;
	}
	set crossOrigin(mode: string | null) {
		this.told.push(`crossOrigin ${(this.#crossOrigin = mode)}`);
	}
}

describe('the volume boost', () => {
	let elements: MediaElement[];
	/** The mixers made, with the factor each applies to its element. */
	let mixers: { element: MediaElement; gain: { value: number }; open: boolean; awake: boolean }[];

	beforeEach(() => {
		elements = [];
		mixers = [];
		const createElement = () => {
			const element = new MediaElement();
			elements.push(element);
			return element;
		};
		vi.stubGlobal('document', { createElement });
		vi.stubGlobal(
			'AudioContext',
			class {
				createGain = () => ({ gain: { value: 1 }, connect: (to: object) => to });
				createMediaElementSource(element: MediaElement) {
					const connect = (node: { gain: { value: number } }) => {
						element.told.push('joins the mixer');
						mixers.push({ element, gain: node.gain, open: true, awake: false });
						return node;
					};
					return { connect };
				}
				resume = async () => void (mixers.at(-1)!.awake = true);
				close = async () => void (mixers.at(-1)!.open = false);
			}
		);
		updateSettings({ volume_boost: true });
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		updateSettings({ volume_boost: false });
	});

	type Place = 'this device' | 'our cloud' | 'a media server';

	/** The player at half volume, and a way to load a book that is at one of these places. */
	function player() {
		const engine = new PlayerEngine();
		const internals = engine as unknown as {
			fileIndex: number;
			loadToken: number;
			loadFileAt(position: number, autoplay: boolean, token: number): Promise<void>;
		};
		const item = {
			uuid: 'b1',
			type: ItemType.BOOK,
			relativePath: 'Dune.m4b',
			remoteURL: `https://library.example/Dune.m4b?Expires=${Date.now() / 1000 + 6 * 86400}`
		} as LibraryItem;
		const timeline = { files: [{ item, start: 0, duration: 100 }], chapters: [], duration: 100 };
		engine.state = { ...engine.state, item, timeline, duration: 100, volume: 0.5 };
		const load = async (from: Place) => {
			files.exists.mockResolvedValue(from === 'this device');
			streamSourceFor.mockResolvedValue(
				from === 'a media server' ? { kind: 'url', url: 'https://abs.example/f' } : { kind: 'none' }
			);
			internals.fileIndex = -1;
			await internals.loadFileAt(0, false, internals.loadToken);
			return elements.at(-1)!;
		};
		return { engine, load };
	}

	it.each(['this device', 'our cloud', 'a media server'] as const)(
		'plays a book from %s louder, and may read it: what it may not read is silent',
		async (place) => {
			const element = await player().load(place);
			expect(element.told.slice(0, 2)).toEqual([
				'crossOrigin anonymous',
				expect.stringMatching(/^src /)
			]);
			expect(mixers).toHaveLength(1);
			expect(mixers[0].gain.value).toBeCloseTo(BOOST, 2);
			expect(element.volume).toBe(0.5);
		}
	);

	it('asks to read a book with the boost off too: Chrome refuses the same link to it later', async () => {
		updateSettings({ volume_boost: false });
		const element = await player().load('our cloud');
		expect(element.told[0]).toBe('crossOrigin anonymous');
		expect(mixers).toHaveLength(0);
	});

	it('sets your volume anew when switched on while a book plays: WebKit forgets it then', async () => {
		updateSettings({ volume_boost: false });
		const { engine, load } = player();
		const element = await load('our cloud');
		engine.setBoost(true);
		// By way of another one, as the same one again does nothing. Never a louder one.
		expect(element.told.slice(-3)).toEqual(['joins the mixer', 'volume 0.25', 'volume 0.5']);
		expect(mixers[0].gain.value).toBeCloseTo(BOOST, 2);
	});

	it('leaves the book alone on iOS, where the lock screen would silence it', async () => {
		vi.stubGlobal('navigator', { vendor: 'Apple Computer, Inc.', maxTouchPoints: 5 });
		const element = await player().load('our cloud');
		expect(mixers).toHaveLength(0);
		expect(element.volume).toBe(0.5);
	});

	it.each([
		['in Safari on a Mac', { vendor: 'Apple Computer, Inc.', maxTouchPoints: 0 }],
		['on a touch screen elsewhere, as in Firefox on a Mac', { vendor: '', maxTouchPoints: 5 }]
	])('boosts %s', async (_, browser) => {
		vi.stubGlobal('navigator', browser);
		await player().load('our cloud');
		expect(mixers).toHaveLength(1);
	});

	it('plays the next book in the same element: Safari starts no other one by itself', async () => {
		const { load } = player();
		const pressed = await load('this device');
		expect(await load('our cloud')).toBe(pressed);
	});

	it('wakes the mixer as it asks for the file: later than that Safari may refuse', async () => {
		await player().load('our cloud');
		expect(mixers[0].awake).toBe(true);
	});

	it('wakes it when the book starts: put back at launch, it has been asleep until then', async () => {
		const element = await player().load('our cloud');
		mixers[0].awake = false;
		element.dispatchEvent(new Event('play'));
		expect(mixers[0].awake).toBe(true);
	});

	it('joins the mixer once, however often the volume is moved', async () => {
		const { engine, load } = player();
		const element = await load('our cloud');
		for (const volume of [0.4, 0.3, 0.2]) engine.setVolume(volume);
		expect(mixers).toHaveLength(1);
		expect(element.volume).toBe(0.2);
	});

	it("plays at your volume where there is no Web Audio, as in Safari's Lockdown Mode", async () => {
		vi.stubGlobal('AudioContext', undefined);
		vi.spyOn(console, 'warn').mockImplementationOnce(() => undefined);
		const element = await player().load('our cloud');
		expect(element.volume).toBe(0.5);
		expect(element.told).toContain('load');
	});

	it('leaves the book at your volume once switched off', async () => {
		const { engine, load } = player();
		const element = await load('our cloud');
		engine.setBoost(false);
		expect(mixers[0].gain.value).toBe(1);
		expect(element.volume).toBe(0.5);
	});

	describe("in the desktop app, with a media server that doesn't let the page read its files", () => {
		beforeEach(() => void vi.stubGlobal('window', { __TAURI_INTERNALS__: {} }));

		it('leaves its stream as it is, at your volume', async () => {
			const { engine, load } = player();
			const element = await load('a media server');
			engine.setBoost(true);
			expect(element.told[0]).toBe('crossOrigin null');
			expect(element.volume).toBe(0.5);
			expect(mixers).toHaveLength(0);
		});

		it('gives it another element after a boosted book, whose own stays in the mixer', async () => {
			const { load } = player();
			const boosted = await load('this device');
			const stream = await load('a media server');
			expect(boosted.told.slice(-3)).toEqual(['replaced', 'no src', 'load']);
			expect(stream.told).toContain('src abs.example');
			expect(stream.volume).toBe(0.5);
			expect(mixers).toMatchObject([{ element: boosted, open: false }]);
		});

		it('boosts the books after it again', async () => {
			const { load } = player();
			for (const place of ['this device', 'our cloud'] as const) {
				await load('a media server');
				const element = await load(place);
				expect(mixers.at(-1)).toMatchObject({ element, open: true });
			}
		});
	});
});
