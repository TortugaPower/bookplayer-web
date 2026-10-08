<script lang="ts">
	/**
	 * Placeholder cards shaped like LibraryCard (cover, duration, title, author)
	 * with a soft shimmer, shown while a library or server loads.
	 */
	import { m } from '$lib/paraglide/messages';

	let { count = 12, inline = false }: { count?: number; inline?: boolean } = $props();
</script>

<!-- `inline`: cards only, to sit at the end of an existing grid (loading more). -->
{#if inline}
	{#each Array.from({ length: count }, (_, i) => i) as i (i)}
		<li class="card" aria-hidden="true">
			<span class="cover shimmer"></span>
			<span class="lines">
				<span class="line short shimmer"></span>
				<span class="line shimmer"></span>
				<span class="line mid shimmer"></span>
			</span>
		</li>
	{/each}
{:else}
	<ul class="grid" aria-busy="true">
		<li class="visually-hidden">{m.common_loading()}…</li>
		{#each Array.from({ length: count }, (_, i) => i) as i (i)}
			<li class="card" aria-hidden="true">
				<span class="cover shimmer"></span>
				<span class="lines">
					<span class="line short shimmer"></span>
					<span class="line shimmer"></span>
					<span class="line mid shimmer"></span>
				</span>
			</li>
		{/each}
	</ul>
{/if}

<style>
	/* Same grid as the library page, so nothing jumps when the real cards arrive. */
	.grid {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(clamp(165px, 11vw, 192px), 1fr));
		gap: clamp(14px, 1.4vw, 22px);
	}
	.card {
		background: var(--bg-elev);
		border-radius: 16px;
		overflow: hidden;
		box-shadow: 0 1px 3px rgba(20, 20, 40, 0.08);
		display: grid;
		list-style: none;
	}
	.cover {
		aspect-ratio: 10 / 9;
	}
	.lines {
		padding: 16px 22px 24px;
		display: grid;
		gap: 9px;
	}
	.line {
		height: 12px;
		border-radius: 999px;
	}
	.line.short {
		width: 35%;
		height: 10px;
	}
	.line.mid {
		width: 60%;
	}
	.shimmer {
		display: block;
		background: linear-gradient(
			100deg,
			var(--bg-sunken) 30%,
			color-mix(in srgb, var(--bg-sunken) 70%, var(--fg) 8%) 50%,
			var(--bg-sunken) 70%
		);
		background-size: 300% 100%;
		animation: shimmer 1.4s ease-in-out infinite;
	}
	@keyframes shimmer {
		from {
			background-position: 100% 0;
		}
		to {
			background-position: 0 0;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.shimmer {
			animation: none;
		}
	}
</style>
