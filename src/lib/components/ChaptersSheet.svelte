<script lang="ts">
	import { player, playerView } from '$lib/state/player.svelte';
	import { formatDuration } from '$lib/core/time';
	import { m } from '$lib/paraglide/messages';

	let { onselect, onbookmarks }: { onselect: () => void; onbookmarks: () => void } = $props();
	const s = $derived(playerView.s);
</script>

<ul class="list" role="listbox" aria-label={m.player_chapters()}>
	{#each s.timeline?.chapters ?? [] as ch (ch.index)}
		<li>
			<button
				type="button"
				class="item"
				class:current={ch.index === s.chapterIndex}
				role="option"
				aria-selected={ch.index === s.chapterIndex}
				onclick={() => {
					void player.seekToChapter(ch.index);
					onselect();
				}}
			>
				<span class="t">{ch.title}</span>
				<span class="muted">{formatDuration(ch.start)} · {formatDuration(ch.duration)}</span>
			</button>
		</li>
	{/each}
</ul>
<button type="button" class="btn" onclick={onbookmarks}>{m.player_bookmarks()}</button>

<style>
	.list {
		list-style: none;
		margin: 0 0 12px;
		padding: 0;
		display: grid;
		gap: 2px;
	}
	.item {
		width: 100%;
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 10px 12px;
		border-radius: 8px;
		text-align: left;
	}
	.item:hover {
		background: var(--bg-sunken);
	}
	.current {
		background: var(--accent-2-soft);
		color: var(--accent-2);
		font-weight: 600;
	}
	.t {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
