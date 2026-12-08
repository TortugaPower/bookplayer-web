<script lang="ts">
	// Generic glyphs, as on Android: a triangle for Jellyfin, a book for
	// Audiobookshelf, layers for Hardcover. Not the services' logos.
	let {
		kind,
		size = 40,
		bare = false
	}: {
		kind: string;
		size?: number;
		/** The glyph alone, in the service's colour, for a badge that has its own background. */
		bare?: boolean;
	} = $props();
	const glyph = $derived(Math.round(size * 0.5));
</script>

<span
	class="tile {kind}"
	class:bare
	style:width="{size}px"
	style:height="{size}px"
	aria-hidden="true"
>
	<svg
		width={glyph}
		height={glyph}
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="1.8"
		stroke-linejoin="round"
	>
		{#if kind === 'jellyfin'}
			<path d="M12 3 21.5 20h-19z" /><path d="M12 10 16 17H8z" />
		{:else if kind === 'audiobookshelf'}
			<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z" /><path
				d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"
			/>
		{:else}
			<path d="m12 3 9 5-9 5-9-5z" /><path d="m3 13 9 5 9-5" />
		{/if}
	</svg>
</span>

<style>
	.tile {
		flex: none;
		display: grid;
		place-items: center;
		border-radius: 25%;
	}
	.jellyfin {
		background: color-mix(in srgb, #3488d1 16%, transparent);
		color: #2a6fad;
	}
	.audiobookshelf {
		background: color-mix(in srgb, #d07a2f 18%, transparent);
		color: #a4561b;
	}
	.hardcover {
		background: color-mix(in srgb, #6b56c4 16%, transparent);
		color: #5b47a8;
	}
	.tile.bare {
		background: none;
	}
	:global([data-scheme='dark']) .jellyfin {
		color: #7cb8ee;
	}
	:global([data-scheme='dark']) .audiobookshelf {
		color: #f0a868;
	}
	:global([data-scheme='dark']) .hardcover {
		color: #b3a4ef;
	}
</style>
