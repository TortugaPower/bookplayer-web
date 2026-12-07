import { describe, expect, it } from 'vitest';
import { freshPanel, nextPanel, type PanelMemory } from './video-panel';

const video = { isVideo: true, item: { uuid: 'v1' }, loading: false };
const pressed = { isVideo: false, item: { uuid: 'b2' }, loading: true };
const audioLoaded = { isVideo: false, item: { uuid: 'b2' }, loading: false };

/** The panel through a run of player states. */
function run(states: (typeof video)[], showOnStart: boolean, hideAfterStart = false) {
	let visible = false;
	let memory: PanelMemory = freshPanel();
	states.forEach((s, i) => {
		({ visible, memory } = nextPanel(s, visible, memory, showOnStart));
		if (i === 0 && hideAfterStart) visible = false;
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
		expect(run([video, pressed, video], true, true)).toBe(false);
	});

	it('comes back shown when it was shown and the pressed book fails', () => {
		expect(run([video, pressed, video], true)).toBe(true);
	});

	it('counts the same video after another book loaded as a new start', () => {
		expect(run([video, pressed, audioLoaded, video], true, true)).toBe(true);
	});
});
