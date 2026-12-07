<script lang="ts">
	/**
	 * Over a cover while its book loads, as the phone apps show it: the cover
	 * darkens and lightens, and a row of bars rises and falls. Android's
	 * SoundwaveLoadingOverlay: ten bars, new heights each cycle.
	 */
	import { onMount, untrack } from 'svelte';
	import { m } from '$lib/paraglide/messages';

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

<div class="wave" class:compact role="status" aria-label={m.player_loading()}>
	<div class="bars" aria-hidden="true">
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
		animation: pulse 2s ease-out infinite alternate;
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
			animation: none;
			background: rgba(0, 0, 0, 0.5);
		}
	}
</style>
