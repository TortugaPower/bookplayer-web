import { player, type PlayerState } from '$lib/core/player/engine';

class PlayerView {
	s = $state<PlayerState>(player.state);

	constructor() {
		player.onChange((st) => (this.s = st));
	}

	currentChapter = $derived(
		this.s.timeline && this.s.chapterIndex >= 0
			? this.s.timeline.chapters[this.s.chapterIndex]
			: null
	);
}

export const playerView = new PlayerView();
export { player };
