<script lang="ts">
	import { onProgressSaved } from '$lib/core/integrations/progress';
	import Sheet from './Sheet.svelte';
	import * as repo from '$lib/core/library/repository';
	import { queueDelete, queueFullUpdate, queueMove, queueRename } from '$lib/core/sync/engine';
	import { audioDelete } from '$lib/core/library/audio';
	import { ItemType, type LibraryItem } from '$lib/core/types';
	import { player } from '$lib/state/player.svelte';
	import { toast } from './toast.svelte';
	import { m } from '$lib/paraglide/messages';

	let {
		open = $bindable(false),
		item,
		folder,
		onedit
	}: {
		open?: boolean;
		item: LibraryItem | null;
		folder: LibraryItem | null;
		onedit?: (item: LibraryItem) => void;
	} = $props();

	let mode = $state<'menu' | 'rename' | 'move' | 'delete'>('menu');
	let name = $state('');
	let folders = $state<LibraryItem[]>([]);
	let newFolderName = $state('');

	$effect(() => {
		if (open) {
			mode = 'menu';
			name = item?.title ?? '';
		}
	});

	async function openMove() {
		folders = (await repo.childrenOf(folder?.relativePath ?? '')).filter(
			(f) => f.type === ItemType.FOLDER && f.uuid !== item?.uuid
		);
		mode = 'move';
	}

	async function rename() {
		if (!item || !name.trim()) return;
		try {
			const updated = await repo.renameItem(item.uuid, name.trim());
			if (updated) {
				if (item.type === ItemType.BOOK) await queueFullUpdate(updated);
				else await queueRename(item, name.trim());
			}
			open = false;
		} catch {
			toast.show(m.item_duplicate(), 'error');
		}
	}

	async function moveTo(dest: LibraryItem | null) {
		if (!item) return;
		const moved = await repo.moveItem(item.uuid, dest);
		if (moved) await queueMove(item, dest);
		open = false;
	}

	async function moveToNew() {
		if (!item || !newFolderName.trim()) return;
		try {
			const f = await repo.createFolder(folder, newFolderName.trim());
			await queueFullUpdate(f);
			await moveTo(f);
		} catch {
			toast.show(m.item_duplicate(), 'error');
		}
	}

	async function toggleFinished() {
		if (!item) return;
		const finished = !item.isFinished;
		const updated: LibraryItem = {
			...item,
			isFinished: finished,
			currentTime: finished ? item.duration : 0,
			percentCompleted: finished ? 1 : 0
		};
		await repo.putItem(updated);
		await queueFullUpdate(updated);
		await onProgressSaved(updated);
		open = false;
	}

	async function jumpToStart() {
		if (!item) return;
		const updated: LibraryItem = {
			...item,
			currentTime: 0,
			percentCompleted: 0,
			isFinished: false
		};
		await repo.putItem(updated);
		await queueFullUpdate(updated);
		if (player.state.item?.uuid === item.uuid) await player.seek(0);
		open = false;
	}

	async function remove(shallow: boolean) {
		if (!item) return;
		if (player.state.item?.uuid === item.uuid) await player.unload();
		if (shallow) {
			const r = await repo.deleteFolderShallow(item.uuid);
			if (r) await queueDelete([item], true);
		} else {
			const victims = await repo.deleteItemDeep(item.uuid);
			for (const v of victims) if (v.type === ItemType.BOOK) await audioDelete(v);
			await queueDelete([item]);
		}
		open = false;
	}
</script>

<Sheet bind:open title={item?.title ?? ''}>
	{#if item}
		{#if mode === 'menu'}
			<div class="menu">
				<button
					type="button"
					class="btn"
					onclick={() => {
						if (onedit && item) {
							open = false;
							onedit(item);
						} else mode = 'rename';
					}}>{m.item_edit()}</button
				>
				<button type="button" class="btn" onclick={openMove}>{m.item_move()}</button>
				{#if item.type !== ItemType.FOLDER}
					<button type="button" class="btn" onclick={jumpToStart}>{m.item_jump_start()}</button>
					<button type="button" class="btn" onclick={toggleFinished}
						>{item.isFinished ? m.item_mark_unfinished() : m.item_mark_finished()}</button
					>
				{/if}
				<button type="button" class="btn danger" onclick={() => (mode = 'delete')}
					>{m.item_delete()}</button
				>
			</div>
		{:else if mode === 'rename'}
			<form
				onsubmit={(e) => {
					e.preventDefault();
					void rename();
				}}
			>
				<div class="field">
					<label for="rename">{m.item_name()}</label>
					<input id="rename" bind:value={name} required />
				</div>
				<div class="actions">
					<button type="button" class="btn" onclick={() => (mode = 'menu')}
						>{m.common_cancel()}</button
					>
					<button type="submit" class="btn primary">{m.common_save()}</button>
				</div>
			</form>
		{:else if mode === 'move'}
			<div class="menu">
				{#if folder}
					<button type="button" class="btn" onclick={() => moveTo(null)}
						>{m.item_move_root()}</button
					>
				{/if}
				{#each folders as f (f.uuid)}
					<button type="button" class="btn" onclick={() => moveTo(f)}>{f.title}</button>
				{/each}
				<form
					class="inline"
					onsubmit={(e) => {
						e.preventDefault();
						void moveToNew();
					}}
				>
					<input
						bind:value={newFolderName}
						placeholder={m.item_move_new_folder()}
						aria-label={m.item_move_new_folder()}
					/>
					<button type="submit" class="btn primary" disabled={!newFolderName.trim()}
						>{m.item_move_new_folder()}</button
					>
				</form>
			</div>
		{:else if mode === 'delete'}
			<p>{m.item_delete_confirm({ title: item.title })}</p>
			<div class="menu">
				{#if item.type === ItemType.FOLDER}
					<button type="button" class="btn danger" onclick={() => remove(false)}
						>{m.item_delete_deep()}</button
					>
					<button type="button" class="btn" onclick={() => remove(true)}
						>{m.item_delete_shallow()}</button
					>
				{:else}
					<button type="button" class="btn danger" onclick={() => remove(false)}
						>{m.item_delete()}</button
					>
				{/if}
				<button type="button" class="btn" onclick={() => (mode = 'menu')}
					>{m.common_cancel()}</button
				>
			</div>
		{/if}
	{/if}
</Sheet>

<style>
	.menu {
		display: grid;
		gap: 8px;
	}
	.menu .btn {
		justify-content: flex-start;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 16px;
	}
	.inline {
		display: flex;
		gap: 8px;
	}
	.inline input {
		flex: 1;
		padding: 10px 12px;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--bg-elev);
	}
</style>
