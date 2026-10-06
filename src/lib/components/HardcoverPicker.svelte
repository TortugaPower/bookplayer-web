<script lang="ts">
	import Icon from './Icon.svelte';
	import FolderArt from './FolderArt.svelte';
	import { authorsOf, hardcover, type HardcoverBook } from '$lib/core/integrations/hardcover';
	import { m } from '$lib/paraglide/messages';

	let {
		token,
		initialQuery,
		linked,
		onselect,
		onback
	}: {
		token: string;
		initialQuery: string;
		linked: HardcoverBook | null;
		/** A book to link, or null to unlink. */
		onselect: (book: HardcoverBook | null) => void;
		onback: () => void;
	} = $props();

	// Prefilled once from the item, like Android.
	// svelte-ignore state_referenced_locally
	let text = $state(initialQuery);
	let results = $state<HardcoverBook[]>([]);
	let loading = $state(false);
	let failed = $state(false);
	let input = $state<HTMLInputElement>();

	$effect(() => {
		const q = text.trim();
		let cancelled = false;
		loading = true;
		failed = false;
		// Blank shows popular books right away; typing waits for a pause.
		const timer = setTimeout(
			async () => {
				try {
					const found = q ? await hardcover.search(token, q) : await hardcover.popular(token);
					if (!cancelled) results = found;
				} catch {
					if (!cancelled) {
						results = [];
						failed = true;
					}
				} finally {
					if (!cancelled) loading = false;
				}
			},
			q ? 500 : 0
		);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	});

	$effect(() => {
		input?.focus();
	});
</script>

<div class="picker">
	<div class="top">
		<button type="button" class="btn icon" onclick={onback} aria-label={m.hardcover_back()}>
			<Icon name="back" size={20} />
		</button>
		<h3>{m.hardcover_search_title()}</h3>
		{#if linked}
			<button type="button" class="btn danger unlink" onclick={() => onselect(null)}
				>{m.hardcover_unlink()}</button
			>
		{/if}
	</div>

	<div class="search">
		<Icon name="search" size={18} />
		<input
			bind:this={input}
			bind:value={text}
			type="search"
			placeholder={m.hardcover_search_placeholder()}
			aria-label={m.hardcover_search_placeholder()}
		/>
	</div>

	{#if !text.trim()}<p class="heading muted">{m.hardcover_popular_on()}</p>{/if}

	<div class="list" aria-busy={loading}>
		{#if loading && results.length === 0}
			<p class="state muted">…</p>
		{:else if failed}
			<p class="state muted">{m.hardcover_search_failed()}</p>
		{:else if results.length === 0}
			<p class="state muted">
				{text.trim() ? m.hardcover_no_books_found() : m.hardcover_no_popular_books_found()}
			</p>
		{:else}
			<ul>
				{#each results as book (book.id)}
					<li>
						<button
							type="button"
							class="book"
							class:current={linked?.id === book.id}
							onclick={() => onselect(book)}
						>
							{#if book.image?.url}
								<img src={book.image.url} alt="" loading="lazy" />
							{:else}
								<span class="cover-empty"><FolderArt kind="note" /></span>
							{/if}
							<span class="meta">
								<span class="title">{book.title}</span>
								<span class="author">{authorsOf(book)}</span>
							</span>
							{#if linked?.id === book.id}<Icon name="check" size={18} />{/if}
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</div>

<style>
	.picker {
		display: grid;
		gap: 12px;
	}
	.top {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.top h3 {
		flex: 1;
		margin: 0;
		font: var(--text-h4);
		font-weight: 600;
	}
	.unlink {
		min-height: 32px;
		padding: 0 14px;
	}
	.search {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 12px;
		border-radius: 10px;
		background: var(--bg);
		color: var(--fg-muted);
	}
	.search input {
		flex: 1;
		border: 0;
		background: transparent;
		padding: 10px 0;
		outline: none;
	}
	.heading {
		margin: 0;
		font: var(--text-paragraph-2);
	}
	/* Fixed height, so results arriving never resize the sheet. */
	.list {
		height: 420px;
		overflow: auto;
	}
	.state {
		text-align: center;
		margin-top: 40px;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 4px;
	}
	.book {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 6px;
		border-radius: 10px;
		text-align: left;
		color: var(--fg);
	}
	.book:hover,
	.book.current {
		background: var(--accent-soft);
	}
	.book img,
	.cover-empty {
		width: 40px;
		height: 60px;
		border-radius: 4px;
		object-fit: cover;
		flex: none;
		background: var(--bg-sunken);
		display: block;
		overflow: hidden;
	}
	.meta {
		flex: 1;
		min-width: 0;
		display: grid;
		gap: 2px;
	}
	.title {
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.author {
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
