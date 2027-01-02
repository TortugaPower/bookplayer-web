<script lang="ts">
	/**
	 * The Player controls settings: on the settings page, and in a sheet from
	 * the player bar and the now playing panel.
	 */
	import Switch from './Switch.svelte';
	import { settings } from '$lib/state/settings.svelte';
	import { SKIP_INTERVALS } from '$lib/core/settings';
	import { player } from '$lib/state/player.svelte';
	import { isIOS } from '$lib/core/platform';
	import { m } from '$lib/paraglide/messages';

	/** In a sheet: no cards, tighter rows. */
	let { compact = false }: { compact?: boolean } = $props();
	const s = $derived(settings.value);
	const uid = $props.id();
</script>

<div class="player-settings" class:compact>
	<div class="group" class:card={!compact}>
		<div class="row">
			<label for="{uid}-rewind">{m.settings_rewind()}</label>
			<select
				id="{uid}-rewind"
				value={s.rewind_interval}
				onchange={(e) =>
					settings.set('rewind_interval', Number((e.target as HTMLSelectElement).value))}
			>
				{#each SKIP_INTERVALS as v (v)}<option value={v}>{m.settings_secs({ seconds: v })}</option
					>{/each}
			</select>
		</div>
		<div class="row">
			<label for="{uid}-forward">{m.settings_forward()}</label>
			<select
				id="{uid}-forward"
				value={s.forward_interval}
				onchange={(e) =>
					settings.set('forward_interval', Number((e.target as HTMLSelectElement).value))}
			>
				{#each SKIP_INTERVALS as v (v)}<option value={v}>{m.settings_secs({ seconds: v })}</option
					>{/each}
			</select>
		</div>
	</div>
	<p class="hint">{m.settings_skip_hint()}</p>

	<div class="group" class:card={!compact}>
		<div class="row">
			<label for="{uid}-smart">{m.settings_smart_rewind()}</label>
			<Switch
				id="{uid}-smart"
				checked={s.smart_rewind}
				onchange={(v) => settings.set('smart_rewind', v)}
			/>
		</div>
	</div>
	<p class="hint">{m.settings_smart_rewind_desc({ limit: s.smart_rewind_limit })}</p>

	{#if !isIOS()}
		<div class="group" class:card={!compact}>
			<div class="row">
				<label for="{uid}-boost">{m.settings_boost()}</label>
				<Switch id="{uid}-boost" checked={s.volume_boost} onchange={(v) => player.setBoost(v)} />
			</div>
		</div>
		<p class="hint">{m.settings_boost_desc()}</p>
	{/if}

	<div class="group" class:card={!compact}>
		<div class="row">
			<label id="{uid}-quick" for="{uid}-q1">{m.settings_quick_speeds()}</label>
			<div class="inline" role="group" aria-labelledby="{uid}-quick">
				<input
					id="{uid}-q1"
					type="number"
					min="0.5"
					max="4"
					step="0.05"
					value={s.quick_action_1}
					onchange={(e) =>
						settings.set('quick_action_1', Number((e.target as HTMLInputElement).value))}
					aria-label={m.settings_quick_speed_n({ n: 1 })}
				/>
				<input
					type="number"
					min="0.5"
					max="4"
					step="0.05"
					value={s.quick_action_2}
					onchange={(e) =>
						settings.set('quick_action_2', Number((e.target as HTMLInputElement).value))}
					aria-label={m.settings_quick_speed_n({ n: 2 })}
				/>
				<input
					type="number"
					min="0.5"
					max="4"
					step="0.05"
					value={s.quick_action_3}
					onchange={(e) =>
						settings.set('quick_action_3', Number((e.target as HTMLInputElement).value))}
					aria-label={m.settings_quick_speed_n({ n: 3 })}
				/>
			</div>
		</div>
		<div class="row">
			<label for="{uid}-listbtn">{m.settings_list_button()}</label>
			<select
				id="{uid}-listbtn"
				value={s.list_button_opens}
				onchange={(e) =>
					settings.set(
						'list_button_opens',
						(e.target as HTMLSelectElement).value as 'Chapters' | 'Bookmarks'
					)}
			>
				<option value="Chapters">{m.player_chapters()}</option>
				<option value="Bookmarks">{m.player_bookmarks()}</option>
			</select>
		</div>
		<div class="row">
			<label for="{uid}-remaining">{m.settings_remaining_time()}</label>
			<Switch
				id="{uid}-remaining"
				checked={s.use_remaining_time}
				onchange={(v) => settings.set('use_remaining_time', v)}
			/>
		</div>
		<div class="row">
			<label for="{uid}-chapterctx">{m.settings_chapter_context()}</label>
			<Switch
				id="{uid}-chapterctx"
				checked={s.use_chapter_context}
				onchange={(v) => settings.set('use_chapter_context', v)}
			/>
		</div>
	</div>
</div>

<style>
	.group {
		padding: 0 32px;
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		padding: 22px 0;
		border-top: 1px solid var(--border);
		font: var(--text-subheading);
	}
	.row:first-child {
		border-top: 0;
	}
	.row label {
		cursor: pointer;
	}
	.hint {
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
		margin: 10px 32px 22px;
	}
	select,
	input[type='number'] {
		padding: 6px 28px 6px 10px;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: var(--fg-muted);
		font-size: 16px;
		appearance: none;
		background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='%238f8e95'><path d='M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z'/></svg>");
		background-repeat: no-repeat;
		background-position: right 4px center;
	}
	input[type='number'] {
		width: 64px;
		padding: 6px 8px;
		background-image: none;
		background: var(--bg);
		color: var(--fg);
		text-align: center;
	}
	.inline {
		display: flex;
		gap: 6px;
	}
	/* In a sheet: one flat list, groups split by their hints. */
	.compact .group {
		padding: 0;
	}
	.compact .row {
		padding: 12px 0;
	}
	.compact .hint {
		margin: 2px 0 14px;
		padding-bottom: 14px;
		border-bottom: 1px solid var(--border);
	}
</style>
