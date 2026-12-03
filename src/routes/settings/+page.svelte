<script lang="ts">
	import Switch from '$lib/components/Switch.svelte';
	import PlayerSettings from '$lib/components/PlayerSettings.svelte';
	import { settings } from '$lib/state/settings.svelte';
	import { getFiles } from '$lib/core/storage/files';
	import { m } from '$lib/paraglide/messages';
	import { THEMES, usableTheme } from '$lib/core/themes';
	import { can } from '$lib/core/auth/tier';
	import { session } from '$lib/state/session.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import { updates } from '$lib/state/updates.svelte';
	import { isTauri } from '$lib/core/platform';
	import { openUpgrade } from '$lib/state/upgrade.svelte';
	import { resolve } from '$app/paths';

	const s = $derived(settings.value);
	let storage = $state<{ usage: number; quota: number } | null>(null);
	let persisted = $state(false);

	$effect(() => {
		getFiles().then(async (f) => (storage = await f.estimate()));
		navigator.storage?.persisted?.().then((p) => (persisted = p));
	});

	const mb = (n: number) => `${(n / 1024 / 1024).toFixed(0)} MB`;
	const gb = (n: number) =>
		n > 1024 * 1024 * 1024 ? `${(n / 1024 / 1024 / 1024).toFixed(1)} GB` : mb(n);
	const themesUnlocked = $derived(can.themes(session.tier));
	// What is actually showing: a locked theme falls back to the default.
	const activeTheme = $derived(usableTheme(s.app_theme, themesUnlocked).title);

	/** Desktop only: where the app's own updates stand. */
	const desktop = isTauri();
	const updateStatus = $derived.by(() => {
		switch (updates.phase) {
			case 'checking':
				return m.update_checking();
			case 'current':
				return m.update_current();
			case 'downloading':
				return updates.progress === null
					? m.update_downloading({ version: updates.version ?? '' })
					: m.update_downloading_pct({
							version: updates.version ?? '',
							percent: Math.round(updates.progress * 100)
						});
			case 'ready':
			case 'installing':
				return m.update_ready_body({ version: updates.version ?? '' });
			case 'error':
				return m.update_failed({ message: updates.error ?? '' });
			default:
				return null;
		}
	});
</script>

<svelte:head><title>{m.settings_title()} · {m.app_name()}</title></svelte:head>

<div class="settings">
	<h2>{m.settings_autoplay()}</h2>
	<div class="card group">
		<div class="row">
			<label for="autoplay">{m.settings_autoplay_library()}</label>
			<Switch
				id="autoplay"
				checked={s.autoplay_library}
				onchange={(v) => settings.set('autoplay_library', v)}
			/>
		</div>
		<div class="row">
			<label for="restart">{m.settings_autoplay_restart()}</label>
			<Switch
				id="restart"
				checked={s.autoplay_restart_finished}
				onchange={(v) => settings.set('autoplay_restart_finished', v)}
			/>
		</div>
	</div>
	<p class="hint">{m.settings_autoplay_hint()}</p>

	<h2>{m.settings_player_controls()}</h2>
	<PlayerSettings />

	<h2>{m.settings_library()}</h2>
	<div class="card group">
		<div class="row">
			<label for="pct">{m.settings_progress_percentage()}</label>
			<Switch
				id="pct"
				checked={s.show_progress_percentage}
				onchange={(v) => settings.set('show_progress_percentage', v)}
			/>
		</div>
		<div class="row">
			<label for="ofn">{m.settings_original_file_name()}</label>
			<Switch
				id="ofn"
				checked={s.show_original_file_name}
				onchange={(v) => settings.set('show_original_file_name', v)}
			/>
		</div>
	</div>

	<h2>{m.settings_video()}</h2>
	<div class="card group">
		<div class="row">
			<label for="video-start">{m.settings_video_show_on_start()}</label>
			<Switch
				id="video-start"
				checked={s.video_show_on_start}
				onchange={(v) => settings.set('video_show_on_start', v)}
			/>
		</div>
		<div class="row">
			<label for="video-corner">{m.settings_video_corner()}</label>
			<select
				id="video-corner"
				value={s.video_panel_corner}
				onchange={(e) =>
					settings.set(
						'video_panel_corner',
						(e.target as HTMLSelectElement).value as typeof s.video_panel_corner
					)}
			>
				<option value="bottom-right">{m.corner_bottom_right()}</option>
				<option value="bottom-left">{m.corner_bottom_left()}</option>
				<option value="top-right">{m.corner_top_right()}</option>
				<option value="top-left">{m.corner_top_left()}</option>
			</select>
		</div>
		<div class="row">
			<label for="video-pip">{m.settings_video_pip_on_hide()}</label>
			<Switch
				id="video-pip"
				checked={s.video_pip_on_hide}
				onchange={(v) => settings.set('video_pip_on_hide', v)}
			/>
		</div>
	</div>
	<p class="hint">{m.settings_video_hint()}</p>

	<h2>{m.settings_appearance()}</h2>
	<div class="card group">
		<div class="row">
			<label for="sysmode">{m.settings_system_mode()}</label>
			<Switch
				id="sysmode"
				checked={s.theme_use_system_mode}
				onchange={(v) => settings.set('theme_use_system_mode', v)}
			/>
		</div>
		<div class="row">
			<label for="dark">{m.settings_dark_variant()}</label>
			<Switch
				id="dark"
				checked={s.theme_use_dark_variant}
				disabled={s.theme_use_system_mode}
				onchange={(v) => settings.set('theme_use_dark_variant', v)}
			/>
		</div>
		<div class="row col">
			<div class="theme-head">
				<span id="theme-label">{m.settings_theme()}</span>
				{#if !themesUnlocked}
					<button type="button" class="btn unlock" onclick={() => openUpgrade('themes')}
						><Icon name="lock" size={14} />{m.settings_theme_unlock()}</button
					>
				{/if}
			</div>
			<!-- Every theme shows both of its versions: light on the left, dark on the right. -->
			<div class="themes" role="radiogroup" aria-labelledby="theme-label">
				{#each THEMES as t (t.title)}
					{@const locked = t.locked && !themesUnlocked}
					<button
						type="button"
						role="radio"
						class="theme"
						class:on={activeTheme === t.title}
						class:locked
						aria-checked={activeTheme === t.title}
						aria-describedby={locked ? 'theme-locked-hint' : undefined}
						title={locked ? m.settings_theme_locked() : undefined}
						onclick={() => (locked ? openUpgrade('themes') : settings.set('app_theme', t.title))}
					>
						<span class="swatch" aria-hidden="true">
							{#each [t.light, t.dark] as p, i (i)}
								<span class="half" style:background={p.systemBackground}>
									<span class="aa" style:color={p.primary}>Aa</span>
									<span class="bars">
										<span style:background={p.accent}></span>
										<span style:background={p.accent2}></span>
									</span>
								</span>
							{/each}
						</span>
						<span class="theme-name">
							{t.title}
							{#if locked}<Icon name="lock" size={14} />{/if}
						</span>
					</button>
				{/each}
			</div>
		</div>
	</div>

	{#if !themesUnlocked}<p class="hint" id="theme-locked-hint">{m.settings_theme_locked()}</p>{/if}

	<h2>{m.settings_storage()}</h2>
	<div class="card group">
		{#if storage}
			<div class="row col">
				<span
					>{m.settings_storage_usage({ used: mb(storage.usage), quota: gb(storage.quota) })}</span
				>
				<progress max={storage.quota || 1} value={storage.usage}></progress>
			</div>
		{/if}
		<div class="row">
			<label for="persist">{m.settings_storage_persist()}</label>
			<Switch
				id="persist"
				checked={persisted}
				disabled={persisted}
				onchange={async () => (persisted = await (await getFiles()).requestPersistence())}
			/>
		</div>
	</div>
	{#if persisted}<p class="hint">{m.settings_storage_persisted()}</p>{/if}

	<h2>{m.settings_support()}</h2>
	<div class="card group">
		<div class="row">
			<span class="stack">
				<span>{m.tip_jar()}</span>
				<span class="hint-inline">{m.tip_settings_hint()}</span>
			</span>
			<a class="btn" href={resolve('/tips')}><Icon name="heart" size={16} />{m.tip_title()}</a>
		</div>
	</div>

	{#if desktop}
		<h2>{m.settings_about()}</h2>
		<div class="card group">
			<div class="row">
				<span>{m.settings_version({ version: updates.current ?? '…' })}</span>
				{#if updates.store}
					<!-- The Microsoft Store installs updates itself. -->
				{:else if updates.phase === 'ready' || updates.phase === 'installing'}
					<button
						type="button"
						class="btn primary"
						disabled={updates.phase === 'installing'}
						onclick={() => updates.install()}
						>{updates.phase === 'installing' ? m.update_installing() : m.update_restart()}</button
					>
				{:else}
					<button
						type="button"
						class="btn"
						disabled={updates.phase === 'checking' || updates.phase === 'downloading'}
						onclick={() => updates.check()}>{m.update_check()}</button
					>
				{/if}
			</div>
		</div>
		<p class="hint" role="status">{updateStatus ?? ''}</p>
	{/if}

	<h2>{m.settings_developer()}</h2>
	<div class="card group">
		<div class="row">
			<label for="crash">{m.settings_crash_reports()}</label>
			<Switch
				id="crash"
				checked={s.disable_crash_reports}
				onchange={(v) => settings.set('disable_crash_reports', v)}
			/>
		</div>
	</div>
	<p class="hint">{m.settings_crash_hint()}</p>
</div>

<style>
	.settings {
		max-width: 820px;
		margin: 0 auto;
	}
	h2 {
		font: var(--text-h1);
		letter-spacing: var(--tracking-tight);
		margin: 28px 0 14px;
	}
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
	.row.col {
		flex-direction: column;
		align-items: stretch;
		gap: 8px;
	}
	.row:first-child {
		border-top: 0;
	}
	.row label {
		cursor: pointer;
	}
	.stack {
		display: grid;
		gap: 2px;
	}
	.hint-inline {
		font: var(--text-paragraph-1);
		color: var(--secondary);
	}
	.hint {
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
		margin: 10px 32px 22px;
	}
	select {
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
	progress {
		width: 100%;
		accent-color: var(--accent);
	}
	.theme-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	.btn.unlock {
		min-height: 32px;
		padding: 0 12px;
		gap: 6px;
		background: var(--accent-soft);
		color: var(--accent);
		font: var(--text-paragraph-2);
		font-weight: 600;
	}
	.themes {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
		gap: 14px;
	}
	.theme {
		display: grid;
		gap: 8px;
		padding: 8px 8px 10px;
		border-radius: 14px;
		/* Inside the card: outlined, so the tiles read without a second card color. */
		background: transparent;
		border: 1px solid var(--separator);
		outline: 1px solid transparent;
		color: var(--fg);
		text-align: left;
	}
	.theme:hover {
		border-color: var(--secondary);
	}
	.theme.on {
		border-color: var(--accent);
		outline-color: var(--accent);
	}
	/* Locked themes keep their true colors; the lock and a muted name mark them. */
	.theme.locked .theme-name {
		color: var(--fg-muted);
	}
	.swatch {
		display: grid;
		grid-template-columns: 1fr 1fr;
		height: 64px;
		border-radius: 9px;
		overflow: hidden;
		/* A real border (an inset shadow sits under the halves) keeps a white
		   light half visible on a light card. */
		border: 1px solid var(--separator);
	}
	.half {
		display: grid;
		align-content: center;
		gap: 6px;
		padding: 0 10px;
	}
	.aa {
		font: 600 17px/1 var(--font);
	}
	.bars {
		display: grid;
		gap: 4px;
	}
	.bars span {
		height: 5px;
		border-radius: 999px;
	}
	.bars span:first-child {
		width: 70%;
	}
	.bars span:last-child {
		width: 45%;
	}
	.theme-name {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		padding: 0 4px;
		font: var(--text-paragraph-2);
		font-weight: 500;
	}
	.theme-name :global(svg) {
		color: var(--fg-muted);
		flex: none;
	}
</style>
