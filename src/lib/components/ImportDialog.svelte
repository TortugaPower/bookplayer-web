<script lang="ts">
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import {
		FilesNotListedError,
		importFiles,
		type ImportProgress,
		type Placement
	} from '$lib/core/library/import';
	import { importDiskFiles, type DiskFile } from '$lib/core/library/desktop-import';
	import { childrenOf } from '$lib/core/library/repository';
	import { isAudioFile, isVideoFile } from '$lib/core/paths';
	import { ItemType, type LibraryItem } from '$lib/core/types';
	import { toast } from './toast.svelte';
	import { m } from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';

	let {
		open = $bindable(false),
		files,
		folder
	}: {
		open?: boolean;
		/** Picked in the browser, or on disk by the desktop app's own dialog. */
		files: (File | DiskFile)[];
		folder: LibraryItem | null;
	} = $props();

	type Kind = 'here' | 'existing' | 'newFolder' | 'bound';

	/** The files to import, editable: people can drop any before importing. */
	let list = $state<(File | DiskFile)[]>([]);
	let skipped = $state(0);
	let kind = $state<Kind>('here');
	let name = $state('');
	let folders = $state<LibraryItem[]>([]);
	let targetUuid = $state('');
	let progress = $state<ImportProgress | null>(null);

	$effect(() => {
		if (!open) return;
		// Work from locals only: reading `list` back here would make this effect
		// depend on what it just wrote and re-run forever.
		const picked = [...files];
		const audio = picked.filter((f) => isAudioFile(f.name));
		list = audio;
		skipped = picked.length - audio.length;
		kind = 'here';
		const first = audio[0]?.name ?? '';
		name = first.includes('.') ? first.slice(0, first.lastIndexOf('.')) : first;
		// Folders and bound books right here, to import into.
		void childrenOf(folder?.relativePath ?? '').then((kids) => {
			const containers = kids.filter((k) => k.type !== ItemType.BOOK);
			folders = containers;
			targetUuid = containers[0]?.uuid ?? '';
		});
	});

	const totalBytes = $derived(list.reduce((sum, f) => sum + f.size, 0));
	const target = $derived(folders.find((f) => f.uuid === targetUuid) ?? null);
	const needsName = $derived(kind === 'newFolder' || kind === 'bound');
	const canImport = $derived(
		list.length > 0 && (!needsName || !!name.trim()) && (kind !== 'existing' || !!target)
	);

	function size(bytes: number): string {
		if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
		if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
		return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	}

	function remove(i: number) {
		list = list.filter((_, j) => j !== i);
	}

	async function run() {
		if (!canImport) return;
		const placement: Placement =
			kind === 'here'
				? { kind: 'here' }
				: kind === 'existing'
					? { kind: 'existingFolder', folder: target! }
					: kind === 'newFolder'
						? { kind: 'newFolder', name: name.trim() }
						: { kind: 'bound', name: name.trim() };
		try {
			const onProgress = (p: ImportProgress) => (progress = p);
			const disk = list.filter((f): f is DiskFile => !(f instanceof File));
			const r = disk.length
				? await importDiskFiles(disk, folder, placement, onProgress)
				: await importFiles(list as File[], folder, placement, onProgress);
			toast.show(m.import_done({ count: r.imported.length }));
			if (r.duplicates.length) toast.show(m.import_duplicates({ count: r.duplicates.length }));
			if (r.skipped.length)
				toast.show(
					r.skipped.length === 1
						? m.import_failed_one({ name: r.skipped[0] })
						: m.import_failed({
								count: r.skipped.length,
								names: new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(r.skipped)
							}),
					'error'
				);
		} catch (err) {
			toast.show(
				err instanceof FilesNotListedError
					? m.import_not_listed()
					: m.common_error({ message: err instanceof Error ? err.message : String(err) }),
				'error'
			);
		} finally {
			progress = null;
			open = false;
		}
	}
</script>

<Sheet bind:open title={m.import_title()}>
	{#if progress}
		<p aria-live="polite">{m.import_progress({ done: progress.done, total: progress.total })}</p>
		<progress max={progress.total} value={progress.done}></progress>
	{:else}
		<div class="wrap">
			<section aria-labelledby="import-files">
				<div class="head">
					<h3 id="import-files">{m.import_files_heading()}</h3>
					<span class="muted"
						>{list.length === 1
							? m.import_files_count_one({ size: size(totalBytes) })
							: m.import_files_count({ count: list.length, size: size(totalBytes) })}</span
					>
				</div>
				<!-- Fixed height: removing files never resizes the sheet. -->
				<ul class="files">
					{#each list as file, i (file.name + i)}
						<li>
							<span class="kind" aria-hidden="true">
								<Icon name={isVideoFile(file.name) ? 'film' : 'library'} size={16} />
							</span>
							<span class="file-name" title={file.name}>{file.name}</span>
							<span class="muted file-size">{size(file.size)}</span>
							<button
								type="button"
								class="btn icon"
								aria-label={m.import_remove({ name: file.name })}
								onclick={() => remove(i)}><Icon name="close" size={16} /></button
							>
						</li>
					{:else}
						<li class="empty muted">{m.import_none_left()}</li>
					{/each}
				</ul>
				{#if skipped}<p class="muted note">
						{skipped === 1 ? m.import_skipped_one() : m.import_skipped({ count: skipped })}
					</p>{/if}
			</section>

			<fieldset>
				<legend>{m.import_placement()}</legend>
				<label class="opt" class:on={kind === 'here'}>
					<input type="radio" bind:group={kind} value="here" />
					<span>
						<strong>{m.import_here()}</strong>
						<span class="muted">{folder?.title ?? m.library_root()}</span>
					</span>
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
									<option value={f.uuid}
										>{f.title}{f.type === ItemType.BOUND
											? ` · ${m.import_bound_tag()}`
											: ''}</option
									>
								{/each}
							</select>
						</span>
					</label>
				{/if}
				<label class="opt" class:on={kind === 'newFolder'}>
					<input type="radio" bind:group={kind} value="newFolder" />
					<span><strong>{m.import_new_folder()}</strong></span>
				</label>
				<label class="opt" class:on={kind === 'bound'}>
					<input type="radio" bind:group={kind} value="bound" />
					<span>
						<strong>{m.import_bound()}</strong>
						<span class="muted">{m.import_bound_hint()}</span>
					</span>
				</label>
				{#if needsName}
					<div class="field">
						<label for="import-name">{m.import_folder_name()}</label>
						<input id="import-name" bind:value={name} required />
					</div>
				{/if}
			</fieldset>

			<div class="actions">
				<button type="button" class="btn" onclick={() => (open = false)}>{m.common_cancel()}</button
				>
				<button type="button" class="btn primary" onclick={run} disabled={!canImport}
					>{list.length === 1
						? m.import_action_one()
						: m.import_action({ count: list.length })}</button
				>
			</div>
		</div>
	{/if}
</Sheet>

<style>
	.wrap {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 18px;
	}
	.head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 12px;
		margin-bottom: 8px;
	}
	h3 {
		margin: 0;
		font: var(--text-h4);
	}
	.head .muted {
		font: var(--text-paragraph-2);
	}
	.files {
		list-style: none;
		margin: 0;
		padding: 4px;
		height: 200px;
		overflow: auto;
		border: 1px solid var(--border);
		border-radius: 12px;
		background: var(--bg);
	}
	.files li {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 4px 4px 4px 8px;
		border-radius: 8px;
	}
	.files li:hover {
		background: var(--bg-sunken);
	}
	.kind {
		display: grid;
		color: var(--fg-muted);
		flex: none;
	}
	.file-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.file-size {
		font: var(--text-paragraph-2);
		font-variant-numeric: tabular-nums;
		flex: none;
	}
	.files .empty {
		justify-content: center;
		height: 100%;
	}
	.files .empty:hover {
		background: none;
	}
	.note {
		margin: 6px 4px 0;
		font: var(--text-paragraph-2);
	}
	fieldset {
		border: 0;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 8px;
	}
	legend {
		font: var(--text-h4);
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
	/* A plain native radio, in the accent color. */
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
	progress {
		width: 100%;
	}
</style>
