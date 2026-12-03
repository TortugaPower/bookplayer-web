<script lang="ts">
	/**
	 * Where books just added from a media server should go, asked after they
	 * land in Library, like the phone apps' post-import prompt (iOS
	 * ImportPlacementPrompt, Android ImportCompletionDialog): leave them, move
	 * them into an existing or a new folder, or combine them into one bound book.
	 */
	import Sheet from './Sheet.svelte';
	import * as repo from '$lib/core/library/repository';
	import { queueMove, queueUploadMetadata } from '$lib/core/sync/engine';
	import { ItemType, type LibraryItem } from '$lib/core/types';
	import { toast } from './toast.svelte';
	import { m } from '$lib/paraglide/messages';

	let { open = $bindable(false), items }: { open?: boolean; items: LibraryItem[] } = $props();

	type Kind = 'library' | 'existing' | 'newFolder' | 'bound';

	let kind = $state<Kind>('library');
	let name = $state('');
	let folders = $state<LibraryItem[]>([]);
	let targetUuid = $state('');
	let busy = $state(false);

	$effect(() => {
		if (!open) return;
		const added = new Set(items.map((i) => i.uuid));
		kind = 'library';
		name = '';
		// Folders in Library, where the books landed, other than ones just added.
		void repo.childrenOf('').then((kids) => {
			folders = kids.filter((k) => k.type === ItemType.FOLDER && !added.has(k.uuid));
			targetUuid = folders[0]?.uuid ?? '';
			// The title as the suggested name, numbered when taken: a downloaded
			// volume is itself a folder named after its title.
			const taken = new Set(kids.map((k) => k.relativePath));
			const title = items[0]?.title ?? '';
			let suggestion = title;
			for (let n = 2; suggestion && taken.has(suggestion); n++) suggestion = `${title} ${n}`;
			name = suggestion;
		});
	});

	// Only books combine into a bound book; a volume already is one.
	const canBind = $derived(items.length > 0 && items.every((i) => i.type === ItemType.BOOK));
	const target = $derived(folders.find((f) => f.uuid === targetUuid) ?? null);
	const needsName = $derived(kind === 'newFolder' || kind === 'bound');
	const canApply = $derived(
		!busy && (!needsName || !!name.trim()) && (kind !== 'existing' || !!target)
	);

	async function apply() {
		if (kind === 'library') {
			open = false;
			return;
		}
		if (!canApply) return;
		busy = true;
		try {
			let folder: LibraryItem;
			if (kind === 'existing') folder = target!;
			else {
				try {
					folder = await repo.createFolder(
						null,
						name.trim(),
						kind === 'bound' ? ItemType.BOUND : ItemType.FOLDER
					);
				} catch (err) {
					if (!(err instanceof Error && err.message === 'DUPLICATE_NAME')) throw err;
					toast.show(m.item_duplicate(), 'error');
					return;
				}
				// Registered before the moves: the server files them under it.
				await queueUploadMetadata(folder);
			}
			for (const item of items) {
				const moved = await repo.moveItem(item.uuid, folder);
				if (moved) await queueMove(item, folder);
			}
			open = false;
		} catch (err) {
			toast.show(
				m.common_error({ message: err instanceof Error ? err.message : String(err) }),
				'error'
			);
		} finally {
			busy = false;
		}
	}
</script>

<Sheet bind:open title={m.server_place_title()}>
	<div class="wrap">
		<fieldset>
			<legend class="muted">
				{items.length === 1
					? m.server_place_hint_one({ title: items[0].title })
					: m.server_place_hint({ count: items.length })}
			</legend>
			<label class="opt" class:on={kind === 'library'}>
				<input type="radio" bind:group={kind} value="library" />
				<span><strong>{m.server_place_library()}</strong></span>
			</label>
			{#if folders.length}
				<label class="opt" class:on={kind === 'existing'}>
					<input type="radio" bind:group={kind} value="existing" />
					<span class="grow">
						<strong>{m.import_existing()}</strong>
						<select
							bind:value={targetUuid}
							aria-label={m.import_existing()}
							onfocus={() => (kind = 'existing')}
						>
							{#each folders as f (f.uuid)}
								<option value={f.uuid}>{f.title}</option>
							{/each}
						</select>
					</span>
				</label>
			{/if}
			<label class="opt" class:on={kind === 'newFolder'}>
				<input type="radio" bind:group={kind} value="newFolder" />
				<span><strong>{m.import_new_folder()}</strong></span>
			</label>
			{#if canBind}
				<label class="opt" class:on={kind === 'bound'}>
					<input type="radio" bind:group={kind} value="bound" />
					<span>
						<strong>{m.import_bound()}</strong>
						<span class="muted">{m.import_bound_hint()}</span>
					</span>
				</label>
			{/if}
			{#if needsName}
				<div class="field">
					<label for="place-name">{m.import_folder_name()}</label>
					<input id="place-name" bind:value={name} required />
				</div>
			{/if}
		</fieldset>

		<div class="actions">
			<button type="button" class="btn primary" onclick={apply} disabled={!canApply}
				>{kind === 'library' ? m.server_place_done() : m.server_place_move()}</button
			>
		</div>
	</div>
</Sheet>

<style>
	.wrap {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 18px;
	}
	fieldset {
		border: 0;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 8px;
	}
	legend {
		font: var(--text-paragraph-2);
		margin-bottom: 8px;
		padding: 0;
	}
	.opt {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 48px;
		padding: 8px 12px;
		border-radius: 12px;
		border: 1px solid var(--border);
		cursor: pointer;
	}
	.opt.on {
		border-color: var(--accent);
		background: var(--accent-soft);
	}
	.opt input {
		appearance: auto;
		width: 18px;
		height: 18px;
		margin: 0;
		padding: 0;
		flex: none;
		accent-color: var(--accent);
	}
	.opt > span {
		display: grid;
		gap: 2px;
		min-width: 0;
	}
	.opt .muted {
		font: var(--text-paragraph-2);
	}
	.grow {
		flex: 1;
	}
	.opt select {
		padding: 6px 8px;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--bg-elev);
		color: var(--fg);
		max-width: 100%;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
</style>
