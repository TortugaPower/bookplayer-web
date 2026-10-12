<script lang="ts">
	/** Folder, bound-book or book (music note) illustration used in place of cover art. */
	let { kind = 'folder' }: { kind?: 'folder' | 'bound' | 'note' } = $props();
	// Each drawing needs its own mask id; several sit on one page.
	const uid = $props.id();
	const maskId = `note-cut-${uid}`;
</script>

<svg viewBox="0 0 120 120" class="art" aria-hidden="true">
	{#if kind === 'folder'}
		<g fill="var(--art-ink, var(--folder))" opacity="0.55">
			<path
				d="M30 36h26l6 6h30a4 4 0 0 1 4 4v42a4 4 0 0 1-4 4H30a4 4 0 0 1-4-4V40a4 4 0 0 1 4-4z"
			/>
		</g>
		<g fill="var(--art-ink, var(--folder))" opacity="0.8">
			<path d="M22 46h76a4 4 0 0 1 3.9 4.8l-6.5 36A4 4 0 0 1 91.5 90H26a4 4 0 0 1-4-4z" />
		</g>
	{:else if kind === 'note'}
		<!-- Two flat tiles like the folder's panels, the back one peeking out top
		     right, with a music note cut through both. -->
		<defs>
			<mask id={maskId}>
				<rect width="120" height="120" fill="#fff" />
				<g fill="#000" transform="translate(56 66) scale(0.62) translate(-57.5 -63)">
					<ellipse cx="41" cy="83" rx="10.5" ry="7.5" transform="rotate(-20 41 83)" />
					<ellipse cx="74" cy="76" rx="10.5" ry="7.5" transform="rotate(-20 74 76)" />
					<path d="M46.5 43 85 35v41h-5V45.6l-28.5 6V83h-5z" />
				</g>
			</mask>
		</defs>
		<g fill="var(--art-ink, var(--folder))" mask="url(#{maskId})">
			<rect x="35" y="30" width="62" height="58" rx="8" opacity="0.55" />
			<rect x="25" y="38" width="62" height="58" rx="8" opacity="0.8" />
		</g>
	{:else}
		<g fill="var(--art-ink, var(--folder))">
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
