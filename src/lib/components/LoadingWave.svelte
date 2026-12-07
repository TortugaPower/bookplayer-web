<script lang="ts">
	/**
	 * Over a cover while its book loads, as the phone apps show it: the cover
	 * darkens and lightens, and a row of bars rises and falls. Android's
	 * SoundwaveLoadingOverlay: ten bars, new heights each cycle.
	 */
	import { onMount, untrack } from 'svelte';

	let { bars = 10, compact = false }: { bars?: number; compact?: boolean } = $props();

	const random = () => 0.2 + Math.random() * 0.8;
	// The number of bars is fixed for the life of the overlay.
	let heights = $state(Array.from({ length: untrack(() => bars) }, random));

	onMount(() => {
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		const timer = setInterval(() => (heights = heights.map(random)), 1000);
		return () => clearInterval(timer);
	});
</script>

<!-- Decoration: the player bar announces loading in its own live region. -->
<div class="wave" class:compact aria-hidden="true">
	<div class="bars">
		{#each heights as h, i (i)}
			<i style:transform="scaleY({h})"></i>
		{/each}
	</div>
</div>

<style>
	.wave {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		border-radius: inherit;
		/* Shown only once loading has lasted a moment: a resume sets loading for an
		   instant, and the wave would blink over the cover each time. */
		opacity: 0;
		animation:
			appear 0.2s ease-out 0.25s forwards,
			pulse 2s ease-out infinite alternate;
		z-index: 1;
	}
	.bars {
		display: flex;
		align-items: center;
		gap: 4px;
		height: 40px;
	}
	.compact .bars {
		gap: 2px;
		height: 45%;
	}
	i {
		width: 4px;
		height: 100%;
		border-radius: 2px;
		background: var(--accent);
		transition: transform 0.5s ease;
	}
	.compact i {
		width: 3px;
	}
	@keyframes appear {
		to {
			opacity: 1;
		}
	}
	@keyframes pulse {
		from {
			background: rgba(0, 0, 0, 0.2);
		}
		to {
			background: rgba(0, 0, 0, 0.8);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.wave {
			animation: appear 0.2s ease-out 0.25s forwards;
			background: rgba(0, 0, 0, 0.5);
		}
	}
</style>
