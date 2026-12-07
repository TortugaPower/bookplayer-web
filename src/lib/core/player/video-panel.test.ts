import { describe, expect, it } from 'vitest';
import { freshPanel, nextPanel, type PanelMemory } from './video-panel';

// The states the player sends, as the engine emits them.
const video = { isVideo: true, item: { uuid: 'v1' }, loading: false, timeline: {} };
/** The pressed book, shown loading by the hand-over: no timeline yet. */
const pressed = { isVideo: false, item: { uuid: 'b2' }, loading: true, timeline: null };
/** The pressed book loaded. */
const audioLoaded = { isVideo: false, item: { uuid: 'b2' }, loading: false, timeline: {} };
/** A missing file reported before the video is put back: not loading, no timeline. */
const reported = { isVideo: false, item: { uuid: 'b2' }, loading: false, timeline: null };

/** The panel through a run of player states. */
function run(
	states: { isVideo: boolean; item: { uuid: string }; loading: boolean; timeline: unknown }[],
	showOnStart: boolean,
	/** What the user did to the panel once the video started: hid it, or opened it. */
	afterStart?: 'hide' | 'open'
) {
	let visible = false;
	let memory: PanelMemory = freshPanel();
	states.forEach((s, i) => {
		({ visible, memory } = nextPanel(s, visible, memory, showOnStart));
		if (i === 0 && afterStart) visible = afterStart === 'open';
	});
	return visible;
}

describe('the video panel', () => {
	it('shows for a video starting, when the setting says so', () => {
		expect(run([video], true)).toBe(true);
		expect(run([video], false)).toBe(false);
	});

	it('hides while another book loads, and for an audio book', () => {
		expect(run([video, pressed], true)).toBe(false);
		expect(run([video, pressed, audioLoaded], true)).toBe(false);
	});

	it('stays hidden when it was hidden and the pressed book fails (the video comes back)', () => {
		expect(run([video, pressed, video], true, 'hide')).toBe(false);
	});

	it('comes back shown when it was shown and the pressed book fails', () => {
		expect(run([video, pressed, video], true)).toBe(true);
	});

	it('comes back as it was after a missing file, which reports before the video returns', () => {
		expect(run([video, pressed, reported, video], true, 'hide')).toBe(false);
		expect(run([video, pressed, reported, video], false, 'open')).toBe(true);
	});

	it('counts the same video after another book loaded as a new start', () => {
		expect(run([video, pressed, audioLoaded, video], true, 'hide')).toBe(true);
	});
});
