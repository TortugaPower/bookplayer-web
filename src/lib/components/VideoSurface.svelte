<script lang="ts">
	/**
	 * A slot that hosts the player's media element while mounted and returns it
	 * to the hidden stash when it goes away. Moving the element between parents
	 * inside the same document does not interrupt playback.
	 */
	import { player } from '$lib/state/player.svelte';

	let host = $state<HTMLDivElement>();

	function adopt(el: HTMLVideoElement, into: HTMLElement) {
		// moveBefore keeps playback state across the move, but only works for a
		// node that is already in the document.
		const mover = (into as HTMLElement & { moveBefore?: (n: Node, ref: Node | null) => void })
			.moveBefore;
		if (el.isConnected && typeof mover === 'function') {
			try {
				mover.call(into, el, null);
				return;
			} catch {
				/* fall through */
			}
		}
		into.appendChild(el);
	}

	$effect(() => {
		if (!host) return;
		const el = player.media;
		adopt(el, host);
		return () => {
			const stash = document.getElementById('media-stash');
			if (stash) adopt(el, stash);
		};
	});
</script>

<div class="surface" bind:this={host}></div>

<style>
	.surface {
		width: 100%;
		height: 100%;
		background: #000;
	}
	.surface :global(video) {
		width: 100%;
		height: 100%;
		display: block;
		object-fit: contain;
		background: #000;
	}
</style>
