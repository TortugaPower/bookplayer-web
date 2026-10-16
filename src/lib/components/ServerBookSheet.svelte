<script lang="ts">
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import ServerIcon from './ServerIcon.svelte';
	import FolderArt from './FolderArt.svelte';
	import type { ServerBook } from '$lib/core/integrations/media-servers';
	import type { Connection } from '$lib/core/integrations/connections';
	import { formatDuration } from '$lib/core/time';
	import { m } from '$lib/paraglide/messages';

	let {
		open = $bindable(false),
		book,
		server,
		inLibrary,
		busy,
		onstream,
		ondownload
	}: {
		open?: boolean;
		book: ServerBook | null;
		server: Connection | null;
		inLibrary: boolean;
		busy: boolean;
		onstream: (b: ServerBook) => void;
		ondownload: (b: ServerBook) => void;
	} = $props();

	let coverFailed = $state(false);
	$effect(() => {
		if (book) coverFailed = false;
	});
</script>

<Sheet bind:open title={book?.title ?? ''}>
	{#if book && server}
		<div class="wrap">
			<div class="source">
				<ServerIcon kind={server.kind} size={24} />
				<span>{server.name}</span>
			</div>
			<div class="body">
				<div class="cover" class:art-placeholder={!book.coverUrl || coverFailed}>
					{#if book.coverUrl && !coverFailed}
						<img src={book.coverUrl} alt="" onerror={() => (coverFailed = true)} />
					{:else}
						<FolderArt kind="note" />
					{/if}
				</div>
				<div class="info">
					<div class="stack">
						<h3>{book.title}</h3>
						<span class="muted">{book.author ?? m.server_unknown_author()}</span>
					</div>
					<div class="actions">
						<button
							type="button"
							class="btn primary"
							disabled={busy || inLibrary}
							onclick={() => onstream(book)}
							><Icon name="play" size={18} />{m.server_stream()}</button
						>
						<button type="button" class="btn soft" disabled={busy} onclick={() => ondownload(book)}
							><Icon name="download" size={18} />{m.server_download()}</button
						>
					</div>
					<p class="hint">
						{inLibrary ? m.server_already_in_library() : m.server_stream_download_hint()}
					</p>
				</div>
			</div>
			<dl>
				<dt>{m.server_duration()}</dt>
				<dd>{book.duration ? formatDuration(book.duration) : m.server_unknown()}</dd>
				<dt>{m.server_genres()}</dt>
				<dd>{book.genres || m.server_none()}</dd>
				<dt>{m.server_file_path()}</dt>
				<dd class="path">{book.path ?? m.server_unknown()}</dd>
			</dl>
		</div>
	{/if}
</Sheet>

<style>
	.wrap {
		display: grid;
		gap: 14px;
	}
	.source {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
	}
	.body {
		display: flex;
		gap: 20px;
		flex-wrap: wrap;
	}
	/* Square, like the covers servers send, and never stretched by the text beside it. */
	.cover {
		flex: 0 0 170px;
		align-self: flex-start;
		aspect-ratio: 1;
		border-radius: 10px;
		overflow: hidden;
		box-shadow: 0 6px 18px rgba(20, 20, 40, 0.2);
		position: relative;
	}
	.cover img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.info {
		flex: 1 1 220px;
		min-width: 0;
		display: grid;
		gap: 14px;
		align-content: start;
	}
	.stack {
		display: grid;
		gap: 4px;
	}
	h3 {
		margin: 0;
		font: var(--text-h2);
	}
	.actions {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}
	.soft {
		background: var(--accent-soft);
		color: var(--accent);
		font-weight: 600;
	}
	.hint {
		margin: -6px 0 0;
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
	}
	dl {
		margin: 0;
		display: grid;
		grid-template-columns: 90px minmax(0, 1fr);
		gap: 8px 14px;
		padding: 12px 14px;
		border-radius: 12px;
		border: 1px solid var(--border);
		background: var(--bg-elev);
		font: var(--text-paragraph-2);
	}
	dt {
		color: var(--fg-muted);
	}
	dd {
		margin: 0;
	}
	.path {
		overflow-wrap: anywhere;
	}
</style>
