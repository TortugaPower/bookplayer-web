<script lang="ts">
	/** Folder or bound-book illustration used in place of cover art. */
	let { kind = 'folder' }: { kind?: 'folder' | 'bound' } = $props();
</script>

<svg viewBox="0 0 120 120" class="art" aria-hidden="true">
	{#if kind === 'folder'}
		<g fill="var(--folder)" opacity="0.55">
			<path
				d="M30 36h26l6 6h30a4 4 0 0 1 4 4v42a4 4 0 0 1-4 4H30a4 4 0 0 1-4-4V40a4 4 0 0 1 4-4z"
			/>
		</g>
		<g fill="var(--folder)" opacity="0.8">
			<path d="M22 46h76a4 4 0 0 1 3.9 4.8l-6.5 36A4 4 0 0 1 91.5 90H26a4 4 0 0 1-4-4z" />
		</g>
	{:else}
		<g fill="var(--folder)">
			<path d="M60 28 24 20v76l36 8z" opacity="0.5" />
			<path d="M60 28 96 20v76l-36 8z" opacity="0.7" />
			<path d="M60 28 36 30v66l24 6z" opacity="0.6" />
			<path d="M60 28 84 30v66l-24 6z" opacity="0.8" />
		</g>
	{/if}
</svg>

<style>
	.art {
		width: 100%;
		height: 100%;
		display: block;
	}
</style>
