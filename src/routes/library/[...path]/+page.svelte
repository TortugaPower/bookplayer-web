<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import Icon from '$lib/components/Icon.svelte';
	import LibraryCard from '$lib/components/LibraryCard.svelte';
	import SkeletonGrid from '$lib/components/SkeletonGrid.svelte';
	import ImportDialog from '$lib/components/ImportDialog.svelte';
	import ContextMenu, { type MenuEntry } from '$lib/components/ContextMenu.svelte';
	import type { MenuAt } from '$lib/components/LibraryCard.svelte';
	import EditItemSheet from '$lib/components/EditItemSheet.svelte';
	import FolderPicker from '$lib/components/FolderPicker.svelte';
	import Sheet from '$lib/components/Sheet.svelte';
	import Switch from '$lib/components/Switch.svelte';
	import ServerIcon from '$lib/components/ServerIcon.svelte';
	import { listServers } from '$lib/core/integrations/servers';
	import { onConnectionsChange, type Connection } from '$lib/core/integrations/connections';
	import { library } from '$lib/state/library.svelte';
	import { session } from '$lib/state/session.svelte';
	import { player, playerView } from '$lib/state/player.svelte';
	import { ItemType, type LibraryItem, type SortMode, type SortPreference } from '$lib/core/types';
	import * as repo from '$lib/core/library/repository';
	import {
		queueDelete,
		queueMove,
		queuePositionChange,
		queueUploadMetadata
	} from '$lib/core/sync/engine';
	import { audioDelete } from '$lib/core/library/audio';
	import { pickDiskFiles, type DiskFile } from '$lib/core/library/desktop-import';
	import { isTauri } from '$lib/core/platform';
	import { parentPath } from '$lib/core/paths';
	import { setFinished } from '$lib/core/library/finished';
	import { toast } from '$lib/components/toast.svelte';
	import { m } from '$lib/paraglide/messages';
	import { tick } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';

	const folderPath = $derived(decodeURIComponent(page.params.path ?? ''));

	let fileInput = $state<HTMLInputElement>();
	let pendingFiles = $state<(File | DiskFile)[]>([]);
	let showImport = $state(false);
	let addMenu = $state(false);
	let servers = $state<Connection[]>([]);

	$effect(() => {
		const load = async () => (servers = await listServers());
		void load();
		return onConnectionsChange(() => void load());
	});
	let showSort = $state(false);
	/** The sort being picked in the popup; applied only on Apply. */
	let sortDraft = $state<SortPreference>({ sort: 'metadataTitle', reversed: false });

	$effect(() => {
		if (showSort) sortDraft = { ...library.sort };
	});
	let showNewFolder = $state(false);
	let showMove = $state(false);
	let showEdit = $state(false);
	let editItem = $state<LibraryItem | null>(null);
	let showDelete = $state(false);
	let newFolderName = $state('');
	/** The item menu (right-click or ⋯), and what Move and Delete act on. */
	let menu = $state<{ item: LibraryItem; at: MenuAt } | null>(null);
	let moveTargets = $state<LibraryItem[]>([]);
	let deleteTargets = $state<LibraryItem[]>([]);
	let query = $state('');
	let results = $state<LibraryItem[]>([]);
	let dragging = $state(false);
	let filter = $state<'all' | 'finished' | 'unfinished'>('all');
	let searching = $state(false);
	let searchButton = $state<HTMLButtonElement>();
	/** Close search and give focus back to its button, not to the top of the page. */
	async function closeSearch() {
		query = '';
		searching = false;
		await tick();
		searchButton?.focus();
	}
	let searchInput = $state<HTMLInputElement>();
	let selecting = $state(false);
	/**
	 * Picked items by uuid. A search can pick from any folder, so each keeps the
	 * copy it was picked as, and the folder or the results give a fresher one.
	 */
	const selected = new SvelteMap<string, LibraryItem>();

	$effect(() => {
		void library.open(folderPath);
		menu = null;
		selecting = false;
		selected.clear();
	});

	$effect(() => {
		const q = query;
		if (!q.trim()) {
			results = [];
			return;
		}
		let cancelled = false;
		const run = () =>
			repo.search(q).then((r) => {
				if (!cancelled) results = r;
			});
		void run();
		// A change made while searching (mark, rename, delete) shows in the results.
		const off = repo.onLibraryChange(() => void run());
		return () => {
			cancelled = true;
			off();
		};
	});

	// Manifest shortcuts: /library?action=play|rewind|forward
	$effect(() => {
		const action = page.url.searchParams.get('action');
		if (!action || !playerView.s.item) return;
		if (action === 'play') void player.toggle();
		else if (action === 'rewind') void player.rewind();
		else if (action === 'forward') void player.forward();
		void goto(resolve('/library'), { replaceState: true });
	});

	const visible = $derived(
		(query.trim() ? results : library.items).filter((i) =>
			filter === 'all' ? true : filter === 'finished' ? i.isFinished : !i.isFinished
		)
	);
	const selectedItems = $derived.by(() => {
		const fresh = new Map([...library.items, ...results].map((i) => [i.uuid, i]));
		return [...selected].map(([uuid, item]) => fresh.get(uuid) ?? item);
	});

	function pathHref(p: string) {
		return p ? resolve('/library/[...path]', { path: p }) : resolve('/library');
	}

	async function open(item: LibraryItem) {
		if (item.type === ItemType.FOLDER) {
			await goto(pathHref(item.relativePath));
			return;
		}
		if (playerView.s.item?.uuid === item.uuid) {
			await player.toggle();
			return;
		}
		await player.load(item, { autoplay: true, siblings: library.items });
	}

	/** Play the first book in a folder (descending into subfolders) without opening it. */
	async function playFolder(folder: LibraryItem) {
		let current: LibraryItem | null = folder;
		for (let depth = 0; current && depth < 10; depth++) {
			const kids = await repo.sortedChildren(current);
			const book = kids.find((k) => k.type !== ItemType.FOLDER);
			if (book) {
				await player.load(book, { autoplay: true, siblings: kids });
				return;
			}
			current = kids.find((k) => k.type === ItemType.FOLDER) ?? null;
		}
	}

	function options(item: LibraryItem, at: MenuAt) {
		// Selecting: the menu acts on the selection, which takes in the clicked card.
		if (selecting) selected.set(item.uuid, item);
		menu = { item, at };
	}

	function endSelection() {
		selecting = false;
		selected.clear();
	}

	function edit(item: LibraryItem) {
		editItem = item;
		showEdit = true;
	}

	function askMove(items: LibraryItem[]) {
		moveTargets = items;
		showMove = true;
	}

	function askDelete(items: LibraryItem[]) {
		deleteTargets = items;
		showDelete = true;
	}

	async function mark(items: LibraryItem[], finished: boolean) {
		await setFinished(items, finished);
		if (selecting) endSelection();
	}

	async function jumpToStart(item: LibraryItem) {
		const updated: LibraryItem = {
			...item,
			currentTime: 0,
			percentCompleted: 0,
			isFinished: false
		};
		await repo.putItem(updated);
		await queuePositionChange(updated);
		if (player.state.item?.uuid === item.uuid) await player.seek(0);
	}

	const menuEntries = $derived.by((): MenuEntry[] => {
		if (!menu) return [];
		const items = selecting ? selectedItems : [menu.item];
		const one = items.length === 1 ? items[0] : null;
		const finished = items.length > 0 && items.every((i) => i.isFinished);
		return [
			{
				label: m.item_edit(),
				icon: 'pencil',
				disabled: !one,
				onselect: () => one && edit(one)
			},
			{ label: m.item_move(), icon: 'arrowRight', onselect: () => askMove(items) },
			'separator',
			...(one && one.type !== ItemType.FOLDER
				? [
						{
							label: m.item_jump_start(),
							icon: 'prev',
							onselect: () => void jumpToStart(one)
						}
					]
				: []),
			{
				label: finished ? m.item_mark_unfinished() : m.item_mark_finished(),
				icon: finished ? 'refresh' : 'check',
				onselect: () => void mark(items, !finished)
			},
			'separator',
			{ label: m.item_delete(), icon: 'trash', danger: true, onselect: () => askDelete(items) }
		];
	});

	function toggle(item: LibraryItem) {
		if (selected.has(item.uuid)) selected.delete(item.uuid);
		else selected.set(item.uuid, item);
	}

	/** The desktop app picks with the system's own dialog, the browser with the file input. */
	async function pickFiles() {
		if (!isTauri()) {
			fileInput?.click();
			return;
		}
		try {
			const picked = await pickDiskFiles(m.import_filter_audio());
			if (picked.length === 0) return;
			pendingFiles = picked;
			showImport = true;
		} catch (err) {
			toast.show(
				m.common_error({ message: err instanceof Error ? err.message : String(err) }),
				'error'
			);
		}
	}

	function onFiles(files: FileList | null) {
		if (!files || files.length === 0) return;
		pendingFiles = [...files];
		showImport = true;
	}

	async function createFolder() {
		try {
			const f = await repo.createFolder(library.folder, newFolderName.trim());
			// Registered (PUT), as import and iOS do: an update (POST) only changes
			// rows the server has, so the folder never reached it.
			await queueUploadMetadata(f);
			showNewFolder = false;
			newFolderName = '';
		} catch {
			toast.show(m.item_duplicate(), 'error');
		}
	}

	async function moveTo(dest: LibraryItem | null | { newFolder: string }) {
		let target: LibraryItem | null;
		try {
			if (dest && 'newFolder' in dest) {
				target = await repo.createFolder(library.folder, dest.newFolder);
				await queueUploadMetadata(target);
			} else {
				target = dest;
			}
		} catch {
			toast.show(m.item_duplicate(), 'error');
			return;
		}
		for (const item of moveTargets) {
			if (
				target &&
				(target.uuid === item.uuid || target.relativePath.startsWith(item.relativePath + '/'))
			)
				continue;
			const moved = await repo.moveItem(item.uuid, target);
			if (moved) await queueMove(item, target);
		}
		showMove = false;
		if (selecting) endSelection();
	}

	// Everything picked is finished → offer "unfinished"; otherwise "finished".
	const allFinished = $derived(
		selectedItems.length > 0 && selectedItems.every((i) => i.isFinished)
	);

	/** `shallow`: a single folder goes, its contents move up a level. */
	async function remove(shallow = false) {
		for (const item of deleteTargets) {
			if (player.state.item?.uuid === item.uuid) await player.unload();
			if (shallow) {
				if (await repo.deleteFolderShallow(item.uuid)) await queueDelete([item], true);
				continue;
			}
			const victims = await repo.deleteItemDeep(item.uuid);
			for (const v of victims) if (v.type === ItemType.BOOK) await audioDelete(v);
			await queueDelete([item]);
		}
		showDelete = false;
		if (selecting) endSelection();
	}

	const deleteFolder = $derived(
		deleteTargets.length === 1 && deleteTargets[0].type === ItemType.FOLDER
	);

	const sortModes: { value: SortMode; label: () => string }[] = [
		{ value: 'metadataTitle', label: m.library_sort_title },
		{ value: 'fileName', label: m.library_sort_file_name },
		{ value: 'mostRecent', label: m.library_sort_recent },
		{ value: 'custom', label: m.library_sort_custom }
	];
</script>

<svelte:head><title>{library.folder?.title ?? m.nav_library()} · {m.app_name()}</title></svelte:head
>

<div
	class="library"
	class:dragging
	role="presentation"
	ondragover={(e) => {
		e.preventDefault();
		dragging = true;
	}}
	ondragleave={() => (dragging = false)}
	ondrop={(e) => {
		e.preventDefault();
		dragging = false;
		onFiles(e.dataTransfer?.files ?? null);
	}}
>
	<header class="head">
		<div class="crumbs">
			{#if folderPath}
				<a class="back" href={pathHref(parentPath(folderPath))} aria-label={m.library_back()}
					><Icon name="back" /></a
				>
			{/if}
			<h1 class="page-title">{library.folder?.title ?? m.library_root()}</h1>
		</div>
		<div class="actions">
			{#if !selecting}
				<div class="add-wrap">
					<button
						type="button"
						class="btn primary add"
						aria-haspopup="menu"
						aria-expanded={addMenu}
						onclick={() => (addMenu = !addMenu)}
						><Icon name="plus" size={18} />{m.library_add()}</button
					>
					{#if addMenu}
						<div class="add-menu" role="menu">
							<button
								type="button"
								role="menuitem"
								onclick={() => {
									addMenu = false;
									void pickFiles();
								}}><Icon name="upload" size={18} />{m.library_add_from_computer()}</button
							>
							{#each servers as c (c.id)}
								<a role="menuitem" href={resolve('/servers/[id]', { id: c.id })}
									><ServerIcon kind={c.kind} size={26} />{m.library_add_from_server({
										name: c.name
									})}</a
								>
							{/each}
							<hr />
							<a role="menuitem" href={resolve('/integrations')}
								><Icon name="plus" size={18} />{m.library_connect_server()}</a
							>
						</div>
					{/if}
				</div>
			{/if}
		</div>
	</header>
	<!-- Selection swaps the filter row for the selection bar; both rows keep
	     their height, so the grid never jumps. -->
	{#if selecting}
		<div class="toolbar selection">
			<span class="count" aria-live="polite">{m.library_selected({ count: selected.size })}</span>
			<div class="actions">
				<button
					type="button"
					class="btn"
					onclick={() => library.items.forEach((i) => selected.set(i.uuid, i))}
					>{m.library_select_all()}</button
				>
				<button
					type="button"
					class="btn"
					onclick={() => selectedItems[0] && edit(selectedItems[0])}
					disabled={selected.size !== 1}>{m.library_edit()} <Icon name="pencil" size={18} /></button
				>
				<button
					type="button"
					class="btn"
					onclick={() => askMove(selectedItems)}
					disabled={selected.size === 0}
					>{m.library_move()} <Icon name="arrowRight" size={18} /></button
				>
				<button
					type="button"
					class="btn"
					onclick={() => mark(selectedItems, !allFinished)}
					disabled={selected.size === 0}
					>{allFinished ? m.library_mark_unfinished() : m.library_mark_finished()}
					<Icon name={allFinished ? 'refresh' : 'check'} size={18} /></button
				>
				<button
					type="button"
					class="btn"
					onclick={() => askDelete(selectedItems)}
					disabled={selected.size === 0}>{m.item_delete()} <Icon name="trash" size={18} /></button
				>
				<button
					type="button"
					class="btn done"
					onclick={() => {
						selecting = false;
						selected.clear();
					}}>{m.library_done()}</button
				>
			</div>
		</div>
	{:else}
		<div class="toolbar">
			<div class="chips" role="group" aria-label={m.library_sort()}>
				<button
					type="button"
					class="btn chip"
					aria-pressed={filter === 'all'}
					onclick={() => (filter = 'all')}>{m.library_filter_all()}</button
				>
				<button
					type="button"
					class="btn chip"
					aria-pressed={filter === 'finished'}
					onclick={() => (filter = 'finished')}>{m.library_filter_finished()}</button
				>
				<button
					type="button"
					class="btn chip"
					aria-pressed={filter === 'unfinished'}
					onclick={() => (filter = 'unfinished')}>{m.library_filter_unfinished()}</button
				>
			</div>
			<div class="tools">
				{#if searching}
					<label class="search">
						<Icon name="search" size={20} />
						<input
							bind:this={searchInput}
							type="search"
							placeholder={m.library_search_placeholder()}
							bind:value={query}
							aria-label={m.library_search()}
							onblur={() => {
								if (!query.trim()) searching = false;
							}}
							onkeydown={(e) => {
								if (e.key === 'Escape') void closeSearch();
							}}
						/>
					</label>
					<!-- Phone only: the field takes the row, so this closes it like iOS. Pressing it
					     keeps focus in the field: an empty field closes search on blur, which would
					     take Cancel away before its click and let the tap land on what comes back. -->
					<button
						type="button"
						class="cancel"
						onmousedown={(e) => e.preventDefault()}
						onclick={closeSearch}>{m.common_cancel()}</button
					>
				{:else}
					<button
						bind:this={searchButton}
						type="button"
						class="plain"
						onclick={async () => {
							searching = true;
							await tick();
							searchInput?.focus();
						}}
						aria-label={m.library_search()}><Icon name="search" size={24} /></button
					>
				{/if}
				<button
					type="button"
					class="btn chip icon-only"
					onclick={() => (showNewFolder = true)}
					aria-label={m.library_new_folder()}><Icon name="folderAdd" size={20} /></button
				>
				{#if session.canSync}
					<button
						type="button"
						class="btn chip icon-only sync"
						onclick={() => library.refresh()}
						aria-label={m.library_refresh()}
					>
						<Icon name="refresh" size={20} />
					</button>
				{/if}
				<button
					type="button"
					class="btn chip"
					onclick={() => (selecting = true)}
					disabled={library.items.length === 0}>{m.library_select()}</button
				>
				<button type="button" class="btn chip" onclick={() => (showSort = true)}
					>{m.library_sort()} <Icon name="list" size={18} /></button
				>
			</div>
		</div>
	{/if}
	<input
		bind:this={fileInput}
		type="file"
		accept="audio/*,.m4b,.m4a,.mp3,.aac,.ogg,.opus,.flac,.wav,.mp4,.m4v,.mov,.mkv,.webm"
		multiple
		hidden
		onchange={(e) => onFiles((e.target as HTMLInputElement).files)}
	/>

	{#if library.loading}
		<SkeletonGrid />
	{:else if library.items.length === 0 && !query.trim()}
		<div class="empty">
			<h2>{m.library_empty_title()}</h2>
			<p class="muted">{m.library_empty_hint()}</p>
			<button type="button" class="btn primary" onclick={() => void pickFiles()}
				>{m.library_import()}</button
			>
		</div>
	{:else if visible.length === 0}
		<p class="muted">{m.library_no_results()}</p>
	{:else}
		<ul class="grid">
			{#each visible as item (item.uuid)}
				<LibraryCard
					{item}
					selectable={selecting}
					selected={selected.has(item.uuid)}
					onopen={open}
					onoptions={options}
					menuOpen={menu?.item.uuid === item.uuid}
					ontoggle={toggle}
					onplayfolder={playFolder}
				/>
			{/each}
		</ul>
	{/if}

	{#if dragging}
		<div class="drop" aria-hidden="true">{m.import_drop()}</div>
	{/if}
</div>

<ImportDialog bind:open={showImport} files={pendingFiles} folder={library.folder} />
{#if menu}
	<!-- Optional chains: the props are read once more as the menu closes. -->
	<ContextMenu
		x={menu?.at.x ?? 0}
		y={menu?.at.y ?? 0}
		flipY={menu?.at.flipY}
		align={menu?.at.align}
		opener={menu?.at.opener}
		label={m.item_options({ title: menu?.item.title ?? '' })}
		items={menuEntries}
		onclose={() => (menu = null)}
	/>
{/if}
<EditItemSheet bind:open={showEdit} item={editItem} />
<FolderPicker
	bind:open={showMove}
	currentFolder={library.folder}
	exclude={moveTargets.map((i) => i.uuid)}
	onpick={moveTo}
/>

<Sheet bind:open={showDelete} title={m.item_delete()}>
	<p>
		{deleteTargets.length === 1
			? m.item_delete_confirm({ title: deleteTargets[0].title })
			: m.library_delete_selected({ count: deleteTargets.length })}
	</p>
	<div class="row-end">
		<button type="button" class="btn" onclick={() => (showDelete = false)}
			>{m.common_cancel()}</button
		>
		{#if deleteFolder}
			<button type="button" class="btn" onclick={() => remove(true)}
				>{m.item_delete_shallow()}</button
			>
			<button type="button" class="btn danger" onclick={() => remove()}
				>{m.item_delete_deep()}</button
			>
		{:else}
			<button type="button" class="btn danger" onclick={() => remove()}>{m.item_delete()}</button>
		{/if}
	</div>
</Sheet>

<Sheet bind:open={showSort} title={m.library_sort()}>
	<!-- A draft: nothing changes until Apply. -->
	<div class="sort">
		<div class="sort-modes" role="radiogroup" aria-label={m.library_sort()}>
			{#each sortModes as s (s.value)}
				<label class="sort-opt" class:on={sortDraft.sort === s.value}>
					<input type="radio" name="sort" value={s.value} bind:group={sortDraft.sort} />
					<span>{s.label()}</span>
				</label>
			{/each}
		</div>
		<div class="sort-reverse">
			<label for="sort-reverse">{m.library_sort_reverse()}</label>
			<Switch
				id="sort-reverse"
				checked={sortDraft.reversed}
				onchange={(v) => (sortDraft.reversed = v)}
			/>
		</div>
		<div class="row-end">
			<button type="button" class="btn" onclick={() => (showSort = false)}
				>{m.common_cancel()}</button
			>
			<button
				type="button"
				class="btn primary"
				onclick={() => {
					library.setSort({ ...sortDraft });
					showSort = false;
				}}>{m.library_sort_apply()}</button
			>
		</div>
	</div>
</Sheet>

<Sheet bind:open={showNewFolder} title={m.library_new_folder()}>
	<form
		onsubmit={(e) => {
			e.preventDefault();
			void createFolder();
		}}
	>
		<div class="field">
			<label for="new-folder">{m.item_name()}</label>
			<input id="new-folder" bind:value={newFolderName} required />
		</div>
		<div class="row-end">
			<button type="button" class="btn" onclick={() => (showNewFolder = false)}
				>{m.common_cancel()}</button
			>
			<button type="submit" class="btn primary" disabled={!newFolderName.trim()}
				>{m.common_ok()}</button
			>
		</div>
	</form>
</Sheet>

<style>
	.library {
		position: relative;
		min-height: 60vh;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-bottom: 18px;
		min-height: var(--control-h);
	}
	.crumbs {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.back {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		border-radius: 50%;
		color: var(--fg-muted);
	}
	.back:hover {
		background: var(--bg-sunken);
		color: var(--fg);
	}
	.actions {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.add {
		height: var(--control-h);
		min-height: 0;
		padding: 0 20px 0 16px;
		font-size: 15px;
	}
	.plain {
		width: var(--control-h);
		height: var(--control-h);
		display: grid;
		place-items: center;
		border-radius: 50%;
		color: var(--primary);
	}
	.plain:hover {
		background: var(--bg-sunken);
	}
	.done {
		background: transparent;
		font-weight: 600;
	}
	.toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		margin-bottom: 28px;
	}
	.chips,
	.tools {
		display: flex;
		align-items: center;
		gap: 12px;
		flex-wrap: wrap;
	}
	.search {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 14px;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--bg-elev);
		color: var(--fg-muted);
		height: var(--control-h);
	}
	.search input {
		border: 0;
		background: transparent;
		padding: 0;
		min-width: 200px;
		color: var(--fg);
		font-size: 15px;
	}
	.search input:focus {
		outline: none;
		box-shadow: none;
	}
	/* On a phone the toolbar can't fit one row: two deliberate rows instead of a
	   ragged wrap. Filters share the first row; search starts the second and
	   the buttons sit at its end. */
	@media (max-width: 600px) {
		.toolbar:not(.selection) {
			flex-direction: column;
			align-items: stretch;
		}
		.toolbar:not(.selection) .chips {
			flex-wrap: nowrap;
			gap: 8px;
		}
		.toolbar:not(.selection) .chips .chip {
			flex: 1;
			min-width: 0;
		}
		.toolbar:not(.selection) .tools {
			flex-wrap: nowrap;
			gap: 8px;
		}
		.tools > .plain,
		.tools > .search {
			margin-right: auto;
		}
		/* While searching, the field and Cancel take the row in place of the buttons. */
		.tools:has(> .search) > :not(.search, .cancel) {
			display: none;
		}
		.tools > .search {
			flex: 1;
			min-width: 0;
		}
		.tools > .cancel {
			display: block;
		}
		.search input {
			min-width: 0;
			width: 100%;
		}
	}
	.cancel {
		display: none;
		flex: none;
		padding: 0 4px;
		height: var(--control-h);
		color: var(--accent);
		font: var(--text-h4);
	}
	.sync {
		position: relative;
	}
	.grid {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		/* Dense grid: cards stay around 170 to 210px on any window
		   (8 columns at 1900px, 7 at 1440px, 6 at 1280px, 5 at 1000px, 2 on a phone). */
		grid-template-columns: repeat(auto-fill, minmax(clamp(165px, 11vw, 192px), 1fr));
		gap: clamp(14px, 1.4vw, 22px);
	}
	.empty {
		text-align: center;
		padding: 60px 20px;
		display: grid;
		gap: 8px;
		justify-items: center;
	}
	.drop {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		background: var(--accent-soft);
		border: 2px dashed var(--accent);
		border-radius: var(--radius);
		font-weight: 600;
		color: var(--accent);
		pointer-events: none;
	}
	.row-end {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 16px;
	}
	.add-wrap {
		position: relative;
	}
	.add-menu {
		position: absolute;
		top: calc(100% + 8px);
		right: 0;
		z-index: 10;
		min-width: 260px;
		display: grid;
		padding: 6px;
		border-radius: 14px;
		background: var(--bg-sheet);
		border: 1px solid var(--sheet-edge);
		box-shadow:
			0 12px 32px rgba(20, 20, 40, 0.18),
			0 2px 6px rgba(20, 20, 40, 0.08);
	}
	.add-menu > button,
	.add-menu > a {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 44px;
		padding: 0 12px;
		border-radius: 10px;
		color: var(--fg);
		text-decoration: none;
		text-align: left;
		white-space: nowrap;
	}
	.add-menu > button:hover,
	.add-menu > a:hover {
		background: var(--accent-soft);
	}
	.add-menu hr {
		border: 0;
		height: 1px;
		background: var(--border);
		margin: 4px 8px;
	}
	.selection {
		min-height: var(--control-h);
	}
	.count {
		font: var(--text-h4);
		font-variant-numeric: tabular-nums;
	}
	.sort {
		display: grid;
		gap: 16px;
	}
	.sort-modes {
		display: grid;
		gap: 8px;
	}
	/* Same option rows as the import popup. */
	.sort-opt {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 48px;
		padding: 8px 12px;
		border-radius: 12px;
		border: 1px solid var(--border);
		cursor: pointer;
		font-weight: 500;
	}
	.sort-opt.on {
		border-color: var(--accent);
		background: var(--accent-soft);
	}
	.sort-opt input {
		appearance: auto;
		width: 18px;
		height: 18px;
		margin: 0;
		padding: 0;
		flex: none;
		accent-color: var(--accent);
	}
	.sort-reverse {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 48px;
		padding: 0 4px 0 12px;
		border-top: 1px solid var(--border);
	}
	.sort-reverse label {
		cursor: pointer;
		font-weight: 500;
	}
</style>
