<script lang="ts">
	/** Rewind/forward glyph (Material replay/forward arc) with the interval printed inside. */
	let {
		direction,
		seconds,
		size = 26
	}: { direction: 'back' | 'forward'; seconds: number; size?: number } = $props();
	const label = $derived(String(seconds));
	const fontSize = $derived(label.length >= 3 ? 5.2 : label.length === 2 ? 6.4 : 7.2);
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
	{#if direction === 'back'}
		<path
			d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"
		/>
	{:else}
		<path
			d="M18 13c0 3.31-2.69 6-6 6s-6-2.69-6-6 2.69-6 6-6v4l5-5-5-5v4c-4.42 0-8 3.58-8 8s3.58 8 8 8 8-3.58 8-8h-2z"
		/>
	{/if}
	<text
		x="12"
		y="15.4"
		text-anchor="middle"
		font-size={fontSize}
		font-weight="700"
		font-family="Inter, system-ui, sans-serif">{label}</text
	>
</svg>
