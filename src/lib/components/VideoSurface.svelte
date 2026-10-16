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
		const into = host;
		if (!into) return;
		const el = player.media;
		adopt(el, into);
		return () => {
			// Another surface may already have taken it (this one can linger while
			// its panel slides out); only park it if it's still here.
			if (el.parentNode !== into) return;
			const stash = document.getElementById('media-stash');
			if (stash) adopt(el, stash);
		};
	});
</script>

<div class="surface" bind:this={host}></div>

<style>
	/* Pinned to the host's box (every host is positioned): in flow, a portrait
	   video would stretch a box that only has an aspect-ratio, past the screen. */
	.surface {
		position: absolute;
		inset: 0;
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
