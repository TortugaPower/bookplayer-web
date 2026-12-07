import { player, playerView } from './player.svelte';
import { settings } from './settings.svelte';
import { freshPanel, nextPanel, type PanelMemory } from '$lib/core/player/video-panel';

/**
 * Where the video picture is shown. The media element itself lives in the
 * player engine; this only tracks which surface should host it.
 */
class VideoState {
	/** The floating panel is open (session only; audio is unaffected). */
	visible = $state(false);
	/** The browser's picture-in-picture window is showing the video. */
	pip = $state(false);
	private panel: PanelMemory = freshPanel();
	private wired = false;

	init() {
		if (this.wired || typeof document === 'undefined') return;
		this.wired = true;
		const media = player.media;
		// Park the element in the document so it can be moved between surfaces later.
		if (!media.isConnected) document.getElementById('media-stash')?.appendChild(media);
		media.addEventListener('enterpictureinpicture', () => (this.pip = true));
		media.addEventListener('leavepictureinpicture', () => (this.pip = false));
		// A video book starting shows the panel when the setting says so; a switch
		// that fails brings it back as it was (core/player/video-panel.ts).
		player.onChange((s) => {
			const next = nextPanel(s, this.visible, this.panel, settings.value.video_show_on_start);
			this.panel = next.memory;
			if (next.visible !== this.visible) this.visible = next.visible;
		});
		document.addEventListener('visibilitychange', () => {
			if (
				document.hidden &&
				settings.value.video_pip_on_hide &&
				playerView.s.isVideo &&
				playerView.s.playing
			)
				void this.enterPip();
		});
	}

	get supported() {
		return (
			typeof document !== 'undefined' &&
			'pictureInPictureEnabled' in document &&
			document.pictureInPictureEnabled
		);
	}

	async enterPip() {
		try {
			if (document.pictureInPictureElement) return;
			await player.media.requestPictureInPicture();
		} catch (err) {
			console.warn('Picture-in-picture unavailable', err);
		}
	}

	async exitPip() {
		try {
			if (document.pictureInPictureElement) await document.exitPictureInPicture();
		} catch {
			/* ignore */
		}
	}
}

export const video = new VideoState();
