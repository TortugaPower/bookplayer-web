<script lang="ts">
	import Icon from './Icon.svelte';
	import Sheet from './Sheet.svelte';
	import * as repo from '$lib/core/library/repository';
	import { ItemType, type LibraryItem } from '$lib/core/types';
	import { m } from '$lib/paraglide/messages';

	let {
		open = $bindable(false),
		currentFolder,
		exclude = [],
		onpick
	}: {
		open?: boolean;
		currentFolder: LibraryItem | null;
		exclude?: string[];
		onpick: (folder: LibraryItem | null | { newFolder: string }) => void;
	} = $props();

	let folders = $state<LibraryItem[]>([]);
	let newName = $state('');

	$effect(() => {
		if (!open) return;
		const skip = new Set(exclude);
		repo.allItems().then((all) => {
			folders = all
				.filter(
					(f) =>
						f.type === ItemType.FOLDER &&
						!skip.has(f.uuid) &&
						!exclude.some((e) => f.relativePath.startsWith(e + '/'))
				)
				.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
		});
	});
</script>

<Sheet bind:open title={m.move_select_folder()}>
	<ul class="folders">
		{#if currentFolder}
			<li>
				<button type="button" onclick={() => onpick(null)}
					><Icon name="library" size={20} /> {m.item_move_root()}</button
				>
			</li>
		{/if}
		{#each folders as f (f.uuid)}
			<li>
				<button type="button" onclick={() => onpick(f)}
					><Icon name="folder" size={20} /> {f.relativePath.split('/').join(' / ')}</button
				>
			</li>
		{/each}
	</ul>
	<form
		class="new"
		onsubmit={(e) => {
			e.preventDefault();
			if (newName.trim()) onpick({ newFolder: newName.trim() });
		}}
	>
		<input
			bind:value={newName}
			placeholder={m.item_move_new_folder()}
			aria-label={m.item_move_new_folder()}
		/>
		<button type="submit" class="btn primary" disabled={!newName.trim()}
			>{m.item_move_new_folder()}</button
		>
	</form>
</Sheet>

<style>
	.folders {
		list-style: none;
		margin: 0 0 12px;
		padding: 0;
	}
	.folders li {
		border-bottom: 1px solid var(--border);
	}
	.folders button {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 16px 4px;
		text-align: left;
		color: var(--fg);
	}
	.folders button:hover {
		color: var(--accent);
	}
	.folders :global(svg) {
		color: var(--accent);
		fill: var(--accent);
	}
	.new {
		display: flex;
		gap: 8px;
	}
	.new input {
		flex: 1;
		padding: 10px 12px;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--bg-elev);
	}
</style>
