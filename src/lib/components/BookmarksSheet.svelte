<script lang="ts">
	import Icon from './Icon.svelte';
	import { player, playerView } from '$lib/state/player.svelte';
	import { bookmarksOf, onLibraryChange } from '$lib/core/library/repository';
	import { deleteBookmark, updateBookmarkNote } from '$lib/core/library/bookmarks';
	import { pullBookmarks } from '$lib/core/sync/engine';
	import { formatDuration } from '$lib/core/time';
	import type { Bookmark } from '$lib/core/types';
	import { m } from '$lib/paraglide/messages';

	let {
		open = false,
		onselect,
		onchapters
	}: { open?: boolean; onselect: () => void; onchapters: () => void } = $props();
	let bookmarks = $state<Bookmark[]>([]);
	let editing = $state<string | null>(null);
	let note = $state('');

	// Only the book matters here: the player's state is replaced several times a
	// second while it plays, and reading it in an effect would rerun the effect
	// (a library read, a pull check) on every tick.
	const bookUuid = $derived(playerView.s.item?.uuid ?? null);

	async function load(uuid: string | null) {
		bookmarks = uuid ? await bookmarksOf(uuid) : [];
	}
	$effect(() => {
		const uuid = bookUuid;
		void load(uuid);
		return onLibraryChange(() => void load(uuid));
	});
	// Bookmarks made on other devices, while the list is on screen.
	$effect(() => {
		if (open && bookUuid) void pullBookmarks(bookUuid);
	});

	async function saveNote(b: Bookmark) {
		if (playerView.s.item) await updateBookmarkNote(playerView.s.item, b, note || null);
		editing = null;
	}
</script>

<div class="wrap">
	<div class="scroll">
		{#if bookmarks.length === 0}
			<p class="muted">{m.bookmarks_empty()}</p>
		{:else}
			<ul class="list">
				{#each bookmarks as b (b.id)}
					<li class="row">
						<button
							type="button"
							class="item"
							onclick={() => {
								void player.seek(b.time);
								onselect();
							}}
						>
							<span class="time">{formatDuration(b.time)}</span>
							<span class="note muted">{b.note ?? ''}</span>
						</button>
						<button
							type="button"
							class="btn icon"
							onclick={() => {
								editing = b.id;
								note = b.note ?? '';
							}}
							aria-label={m.player_bookmark_note()}><Icon name="more" size={18} /></button
						>
						<button
							type="button"
							class="btn icon"
							onclick={() => playerView.s.item && deleteBookmark(playerView.s.item, b)}
							aria-label={m.bookmarks_delete()}
						>
							<Icon name="close" size={18} />
						</button>
					</li>
					{#if editing === b.id}
						<li class="edit">
							<div class="field">
								<label for="note-{b.id}">{m.player_bookmark_note()}</label>
								<input id="note-{b.id}" bind:value={note} />
							</div>
							<div class="actions">
								<button type="button" class="btn" onclick={() => (editing = null)}
									>{m.common_cancel()}</button
								>
								<button type="button" class="btn primary" onclick={() => saveNote(b)}
									>{m.common_save()}</button
								>
							</div>
						</li>
					{/if}
				{/each}
			</ul>
		{/if}
	</div>
	<button type="button" class="btn" onclick={onchapters}>{m.player_chapters()}</button>
</div>

<style>
	/* Fixed height so the sheet does not resize as bookmarks come and go. */
	.wrap {
		height: min(380px, 60vh);
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.scroll {
		flex: 1 1 auto;
		min-height: 0;
		overflow: auto;
	}
	.list {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.item {
		flex: 1;
		display: flex;
		gap: 12px;
		padding: 10px 12px;
		border-radius: 8px;
		text-align: left;
		min-width: 0;
	}
	.item:hover {
		background: var(--bg-sunken);
	}
	.time {
		font-variant-numeric: tabular-nums;
		font-weight: 600;
	}
	.note {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.edit {
		display: grid;
		gap: 8px;
		padding: 8px 12px 12px;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
</style>
