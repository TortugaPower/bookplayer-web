<script lang="ts">
	import Sheet from './Sheet.svelte';
	import {
		importFiles,
		pickAudioFiles,
		type ImportProgress,
		type Placement
	} from '$lib/core/library/import';
	import type { LibraryItem } from '$lib/core/types';
	import { toast } from './toast.svelte';
	import { m } from '$lib/paraglide/messages';

	let {
		open = $bindable(false),
		files,
		folder
	}: { open?: boolean; files: File[]; folder: LibraryItem | null } = $props();

	let kind = $state<'here' | 'newFolder' | 'bound'>('here');
	let name = $state('');
	let progress = $state<ImportProgress | null>(null);

	$effect(() => {
		if (open && files.length > 0 && !name) {
			const first = files[0].name;
			name = first.includes('.') ? first.slice(0, first.lastIndexOf('.')) : first;
		}
	});

	async function run() {
		const audio = pickAudioFiles(files);
		if (audio.length === 0) {
			toast.show(m.import_no_audio(), 'error');
			open = false;
			return;
		}
		const placement: Placement =
			kind === 'here'
				? { kind: 'here' }
				: kind === 'newFolder'
					? { kind: 'newFolder', name }
					: { kind: 'bound', name };
		try {
			const r = await importFiles(audio, folder, placement, (p) => (progress = p));
			toast.show(m.import_done({ count: r.imported.length }));
			if (r.duplicates.length) toast.show(m.import_duplicates({ count: r.duplicates.length }));
		} catch (err) {
			toast.show(
				m.common_error({ message: err instanceof Error ? err.message : String(err) }),
				'error'
			);
		} finally {
			progress = null;
			open = false;
			name = '';
		}
	}
</script>

<Sheet bind:open title={m.import_title()}>
	{#if progress}
		<p aria-live="polite">{m.import_progress({ done: progress.done, total: progress.total })}</p>
		<progress max={progress.total} value={progress.done}></progress>
	{:else}
		<p>{m.import_placement()}</p>
		<div class="choices" role="radiogroup" aria-label={m.import_placement()}>
			<label><input type="radio" bind:group={kind} value="here" /> {m.import_here()}</label>
			<label
				><input type="radio" bind:group={kind} value="newFolder" /> {m.import_new_folder()}</label
			>
			<label><input type="radio" bind:group={kind} value="bound" /> {m.import_bound()}</label>
		</div>
		{#if kind !== 'here'}
			<div class="field">
				<label for="import-name">{m.import_folder_name()}</label>
				<input id="import-name" bind:value={name} required />
			</div>
		{/if}
		<div class="actions">
			<button type="button" class="btn" onclick={() => (open = false)}>{m.common_cancel()}</button>
			<button
				type="button"
				class="btn primary"
				onclick={run}
				disabled={kind !== 'here' && !name.trim()}>{m.library_import()}</button
			>
		</div>
	{/if}
</Sheet>

<style>
	.choices {
		display: grid;
		gap: 8px;
		margin-bottom: 12px;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 16px;
	}
	progress {
		width: 100%;
	}
</style>
