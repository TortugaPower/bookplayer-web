import { player, playerView } from './player.svelte';
import { settings } from './settings.svelte';

/**
 * Where the video picture is shown. The media element itself lives in the
 * player engine; this only tracks which surface should host it.
 */
class VideoState {
	/** The floating panel is open (session only; audio is unaffected). */
	visible = $state(false);
	/** The browser's picture-in-picture window is showing the video. */
	pip = $state(false);
	/** Theater mode: the video fills the window above the player bar. */
	expanded = $state(false);
	private lastUuid: string | null = null;
	private wired = false;

	init() {
		if (this.wired || typeof document === 'undefined') return;
		this.wired = true;
		const media = player.media;
		// Park the element in the document so it can be moved between surfaces later.
		if (!media.isConnected) document.getElementById('media-stash')?.appendChild(media);
		media.addEventListener('enterpictureinpicture', () => (this.pip = true));
		media.addEventListener('leavepictureinpicture', () => (this.pip = false));
		// A video book starting shows the panel when the setting says so.
		player.onChange((s) => {
			// `isVideo` is known only once the file's source is set, after the item.
			const uuid = s.isVideo ? (s.item?.uuid ?? null) : null;
			if (uuid && uuid !== this.lastUuid && settings.value.video_show_on_start) this.visible = true;
			this.lastUuid = uuid;
			if (!s.isVideo) {
				this.visible = false;
				this.expanded = false;
			}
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

	async fullscreen() {
		try {
			await player.media.requestFullscreen();
		} catch (err) {
			console.warn('Fullscreen unavailable', err);
		}
	}
}

export const video = new VideoState();
