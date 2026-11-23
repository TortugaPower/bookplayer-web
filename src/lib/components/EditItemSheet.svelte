<script lang="ts">
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import FolderArt from './FolderArt.svelte';
	import * as repo from '$lib/core/library/repository';
	import { queueArtworkUpload, queueFullUpdate, queueRename } from '$lib/core/sync/engine';
	import { ItemType, type LibraryItem } from '$lib/core/types';
	import HardcoverPicker from './HardcoverPicker.svelte';
	import { hardcoverAccounts } from '$lib/core/integrations/connections';
	import {
		authorsOf,
		buildSearchString,
		type HardcoverBook
	} from '$lib/core/integrations/hardcover';
	import {
		linkHardcoverBook,
		linkedHardcoverBook,
		unlinkHardcoverBook
	} from '$lib/core/integrations/hardcover-sync';
	import { toast } from './toast.svelte';
	import { m } from '$lib/paraglide/messages';

	let { open = $bindable(false), item }: { open?: boolean; item: LibraryItem | null } = $props();

	let title = $state('');
	let author = $state('');
	let artworkFile = $state<File | null>(null);
	let removeArtwork = $state(false);
	let preview = $state<string | null>(null);
	let busy = $state(false);
	let fileInput = $state<HTMLInputElement>();

	// Hardcover: a token to search with, the saved link, and the pending choice.
	let hcToken = $state<string | null>(null);
	let hcInitial = $state<HardcoverBook | null>(null);
	let hcBook = $state<HardcoverBook | null>(null);
	let picking = $state(false);
	const hcChanged = $derived((hcBook?.id ?? null) !== (hcInitial?.id ?? null));

	$effect(() => {
		if (!open || !item) return;
		title = item.title;
		author = item.type === ItemType.BOOK ? (item.author ?? '') : '';
		artworkFile = null;
		removeArtwork = false;
		picking = false;
		hcToken = null;
		hcInitial = hcBook = null;
		if (item.type !== ItemType.FOLDER) {
			const uuid = item.uuid;
			void hardcoverAccounts().then(async (accounts) => {
				if (!accounts.length || item?.uuid !== uuid) return;
				hcToken = accounts[0].token;
				const linked = await linkedHardcoverBook(uuid).catch(() => null);
				if (item?.uuid === uuid) hcInitial = hcBook = linked;
			});
		}
		let url: string | null = null;
		let cancelled = false;
		repo.getArtwork(item.uuid).then((blob) => {
			// A file picked meanwhile wins over the stored artwork.
			if (cancelled || artworkFile) return;
			if (blob) {
				url = URL.createObjectURL(blob);
				preview = url;
			} else {
				preview = item.artworkURL;
			}
		});
		return () => {
			cancelled = true;
			if (url) URL.revokeObjectURL(url);
			preview = null;
		};
	});

	function pick(files: FileList | null) {
		const f = files?.[0];
		if (!f || !f.type.startsWith('image/')) return;
		artworkFile = f;
		removeArtwork = false;
		preview = URL.createObjectURL(f);
	}

	async function save() {
		if (!item) return;
		busy = true;
		try {
			let updated = item;
			const newTitle = title.trim();
			if (newTitle && newTitle !== item.title) {
				const r = await repo.renameItem(item.uuid, newTitle);
				if (r) updated = r;
				if (item.type !== ItemType.BOOK) await queueRename(item, newTitle);
			}
			if (item.type === ItemType.BOOK && (author.trim() || null) !== (item.author ?? null)) {
				updated = { ...updated, author: author.trim() || null };
				await repo.putItem(updated);
			}
			// Only an actual change goes to the server.
			if (updated !== item) await queueFullUpdate(updated);
			if (hcChanged) {
				if (hcBook) await linkHardcoverBook(updated, hcBook);
				else await unlinkHardcoverBook(updated.uuid);
			}
			if (artworkFile) {
				await repo.putArtwork(item.uuid, artworkFile);
				await queueArtworkUpload(updated);
			} else if (removeArtwork) {
				await repo.deleteArtwork(item.uuid);
			}
			open = false;
		} catch (err) {
			toast.show(
				err instanceof Error && err.message === 'DUPLICATE_NAME'
					? m.item_duplicate()
					: m.common_error({ message: String(err) }),
				'error'
			);
		} finally {
			busy = false;
		}
	}
</script>

<Sheet bind:open title={m.edit_title()}>
	{#if item && picking && hcToken}
		<HardcoverPicker
			token={hcToken}
			initialQuery={buildSearchString(title, author)}
			linked={hcBook}
			onback={() => (picking = false)}
			onselect={(book) => {
				hcBook = book;
				// Picking a book takes its title and authors, like Android.
				if (book) {
					title = book.title;
					if (item?.type === ItemType.BOOK) author = authorsOf(book) || author;
				}
				picking = false;
			}}
		/>
	{:else if item}
		<form
			class="form"
			onsubmit={(e) => {
				e.preventDefault();
				void save();
			}}
		>
			<div class="field">
				<label for="edit-title">{m.edit_field_title()}</label>
				<input id="edit-title" bind:value={title} required />
			</div>
			{#if item.type === ItemType.BOOK}
				<div class="field">
					<label for="edit-author">{m.edit_field_author()}</label>
					<input id="edit-author" bind:value={author} />
				</div>
			{/if}

			<div
				class="drop"
				role="group"
				aria-label={m.edit_artwork()}
				ondragover={(e) => e.preventDefault()}
				ondrop={(e) => {
					e.preventDefault();
					pick(e.dataTransfer?.files ?? null);
				}}
			>
				<!-- One fixed-size box for both states, so the sheet never changes height when a picture arrives. -->
				<div class="art-box">
					{#if preview && !removeArtwork}
						<img src={preview} alt="" class="preview" />
					{:else}
						<div class="placeholder art-placeholder"><FolderArt kind="note" /></div>
					{/if}
				</div>
				<div class="drop-actions">
					<button type="button" class="btn upload" onclick={() => fileInput?.click()}
						>{m.edit_upload()} <Icon name="upload" size={16} /></button
					>
					{#if preview && !removeArtwork}
						<button
							type="button"
							class="btn"
							onclick={() => {
								removeArtwork = true;
								artworkFile = null;
							}}>{m.edit_remove_artwork()}</button
						>
					{/if}
				</div>
				<input
					bind:this={fileInput}
					type="file"
					accept="image/*"
					hidden
					onchange={(e) => pick((e.target as HTMLInputElement).files)}
				/>
			</div>

			{#if hcToken}
				<div class="hc">
					<span class="hc-label">{m.hardcover_section()}</span>
					<button type="button" class="hc-card" onclick={() => (picking = true)}>
						{#if hcBook?.image?.url}
							<img src={hcBook.image.url} alt="" />
						{:else}
							<span class="hc-cover"><Icon name="plus" size={20} /></span>
						{/if}
						<span class="hc-meta">
							<span class="hc-title">{hcBook?.title ?? m.hardcover_link_book()}</span>
							<span class="hc-sub"
								>{hcBook ? authorsOf(hcBook) : m.hardcover_search_on_hardcover()}</span
							>
						</span>
						<Icon name="chevron" size={18} />
					</button>
				</div>
			{/if}

			<button type="submit" class="btn primary wide" disabled={busy || !title.trim()}
				>{m.edit_save()}</button
			>
		</form>
	{/if}
</Sheet>

<style>
	.form {
		display: grid;
		gap: 16px;
	}
	.drop {
		border: 1.5px dashed var(--border);
		border-radius: 12px;
		padding: 16px;
		display: grid;
		justify-items: center;
		gap: 12px;
	}
	.art-box {
		width: 220px;
		aspect-ratio: 1;
		border-radius: 8px;
		overflow: hidden;
		box-shadow: var(--shadow);
	}
	.preview,
	.placeholder {
		width: 100%;
		height: 100%;
		display: block;
	}
	.preview {
		object-fit: cover;
	}
	.drop-actions {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
		justify-content: center;
	}
	.upload {
		font-size: 13px;
		min-height: 32px;
		padding: 0 14px;
	}
	.wide {
		width: 100%;
	}
	.hc {
		display: grid;
		gap: 6px;
	}
	.hc-label {
		font: var(--text-paragraph-2);
		color: var(--fg-muted);
	}
	.hc-card {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 8px 12px 8px 8px;
		border: 1px solid var(--border);
		border-radius: 12px;
		text-align: left;
		color: var(--fg);
	}
	.hc-card:hover {
		background: var(--accent-soft);
	}
	.hc-card img,
	.hc-cover {
		width: 32px;
		height: 48px;
		border-radius: 4px;
		object-fit: cover;
		flex: none;
	}
	.hc-cover {
		display: grid;
		place-items: center;
		background: var(--bg);
		color: var(--accent);
	}
	.hc-meta {
		flex: 1;
		min-width: 0;
		display: grid;
		gap: 2px;
	}
	.hc-title {
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.hc-sub {
		font: var(--text-paragraph-2);
		color: var(--fg-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
