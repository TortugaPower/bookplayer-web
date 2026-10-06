<script lang="ts">
	import Switch from '$lib/components/Switch.svelte';
	import { settings } from '$lib/state/settings.svelte';
	import { SKIP_INTERVALS } from '$lib/core/settings';
	import { getFiles } from '$lib/core/storage/files';
	import { player } from '$lib/state/player.svelte';
	import { m } from '$lib/paraglide/messages';
	import { integrationsIntent } from '$lib/state/integrations.svelte';
	import { tick } from 'svelte';
	import { THEMES, usableTheme } from '$lib/core/themes';
	import { can } from '$lib/core/auth/tier';
	import { session } from '$lib/state/session.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import HardcoverAccountSheet from '$lib/components/HardcoverAccountSheet.svelte';
	import AddServerSheet from '$lib/components/AddServerSheet.svelte';
	import ServerDetailsSheet from '$lib/components/ServerDetailsSheet.svelte';
	import ServerIcon from '$lib/components/ServerIcon.svelte';
	import { listServers } from '$lib/core/integrations/servers';
	import type { ServerKind } from '$lib/core/integrations/media-servers';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		connectionToken,
		listConnections,
		onConnectionsChange,
		type Connection
	} from '$lib/core/integrations/connections';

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

	let hardcoverRows = $state<{ connection: Connection; readable: boolean }[]>([]);
	let servers = $state<Connection[]>([]);
	let addMenu = $state(false);
	let addKind = $state<ServerKind>('jellyfin');
	let showAddServer = $state(false);
	let reauth = $state<Connection | null>(null);
	let detailsFor = $state<Connection | null>(null);
	let showDetails = $state(false);
	let editing = $state<Connection | null>(null);
	let showAccount = $state(false);

	async function loadConnections() {
		servers = await listServers();
		const list = await listConnections('hardcover');
		hardcoverRows = await Promise.all(
			list.map(async (connection) => ({
				connection,
				readable: !!(await connectionToken(connection))
			}))
		);
	}

	$effect(() => {
		void loadConnections();
		return onConnectionsChange(() => void loadConnections());
	});

	function openAccount(c: Connection | null) {
		addMenu = false;
		editing = c;
		showAccount = true;
	}

	function addServer(kind: ServerKind) {
		addMenu = false;
		reauth = null;
		addKind = kind;
		showAddServer = true;
	}

	// Arriving from "Connect a server…" or "Server not connected": scroll there, maybe open the flow.
	$effect(() => {
		if (!integrationsIntent.focus) return;
		const add = integrationsIntent.add;
		integrationsIntent.focus = false;
		integrationsIntent.add = null;
		void tick().then(() =>
			document.getElementById('integrations')?.scrollIntoView({ block: 'start' })
		);
		if (add) addServer(add);
	});

	const host = (url: string) => {
		try {
			return new URL(url).host;
		} catch {
			return url;
		}
	};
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
	<div class="card group">
		<div class="row">
			<label for="rewind">{m.settings_rewind()}</label>
			<select
				id="rewind"
				value={s.rewind_interval}
				onchange={(e) =>
					settings.set('rewind_interval', Number((e.target as HTMLSelectElement).value))}
			>
				{#each SKIP_INTERVALS as v (v)}<option value={v}>{m.settings_secs({ seconds: v })}</option
					>{/each}
			</select>
		</div>
		<div class="row">
			<label for="forward">{m.settings_forward()}</label>
			<select
				id="forward"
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

	<div class="card group">
		<div class="row">
			<label for="smart">{m.settings_smart_rewind()}</label>
			<Switch
				id="smart"
				checked={s.smart_rewind}
				onchange={(v) => settings.set('smart_rewind', v)}
			/>
		</div>
	</div>
	<p class="hint">{m.settings_smart_rewind_desc({ limit: s.smart_rewind_limit })}</p>

	<div class="card group">
		<div class="row">
			<label for="boost">{m.settings_boost()}</label>
			<Switch id="boost" checked={s.volume_boost} onchange={(v) => player.setBoost(v)} />
		</div>
	</div>
	<p class="hint">{m.settings_boost_desc()}</p>

	<div class="card group">
		<div class="row">
			<label for="q1">{m.settings_quick_speeds()}</label>
			<div class="inline">
				<input
					id="q1"
					type="number"
					min="0.5"
					max="4"
					step="0.05"
					value={s.quick_action_1}
					onchange={(e) =>
						settings.set('quick_action_1', Number((e.target as HTMLInputElement).value))}
					aria-label="1"
				/>
				<input
					type="number"
					min="0.5"
					max="4"
					step="0.05"
					value={s.quick_action_2}
					onchange={(e) =>
						settings.set('quick_action_2', Number((e.target as HTMLInputElement).value))}
					aria-label="2"
				/>
				<input
					type="number"
					min="0.5"
					max="4"
					step="0.05"
					value={s.quick_action_3}
					onchange={(e) =>
						settings.set('quick_action_3', Number((e.target as HTMLInputElement).value))}
					aria-label="3"
				/>
			</div>
		</div>
		<div class="row">
			<label for="listbtn">{m.settings_list_button()}</label>
			<select
				id="listbtn"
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
			<label for="remaining">{m.settings_remaining_time()}</label>
			<Switch
				id="remaining"
				checked={s.use_remaining_time}
				onchange={(v) => settings.set('use_remaining_time', v)}
			/>
		</div>
		<div class="row">
			<label for="chapterctx">{m.settings_chapter_context()}</label>
			<Switch
				id="chapterctx"
				checked={s.use_chapter_context}
				onchange={(v) => settings.set('use_chapter_context', v)}
			/>
		</div>
	</div>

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

	<h2 id="integrations">{m.settings_integrations()}</h2>
	<p class="hint lead">{m.settings_integrations_hint()}</p>

	{#if servers.length}
		<h3 class="group-title">{m.settings_media_servers()}</h3>
		<div class="card group">
			{#each servers as c (c.id)}
				<button
					type="button"
					class="row link conn"
					onclick={() => {
						detailsFor = c;
						showDetails = true;
					}}
				>
					<ServerIcon kind={c.kind} size={40} />
					<span class="account">
						<span>{c.name}</span>
						<span class="sub"
							>{host(c.server?.url ?? '')} · {c.server?.username ?? m.server_anonymous()} · {c.kind ===
							'jellyfin'
								? m.server_jellyfin()
								: m.server_audiobookshelf()}</span
						>
					</span>
					{#if c.server?.expired}
						<span class="status bad">{m.server_status_expired()}</span>
					{:else}
						<span class="status ok">{m.server_status_connected()}</span>
					{/if}
					<Icon name="chevron" size={16} />
				</button>
			{/each}
		</div>
	{/if}

	{#if hardcoverRows.length}
		<h3 class="group-title">{m.settings_reading_trackers()}</h3>
		<div class="card group">
			{#each hardcoverRows as row (row.connection.id)}
				<button type="button" class="row link conn" onclick={() => openAccount(row.connection)}>
					<ServerIcon kind="hardcover" size={40} />
					<span class="account">
						<span>{row.connection.name}</span>
						<span class="sub"
							>{row.readable ? m.hardcover_section() : m.hardcover_account_unreadable()}</span
						>
					</span>
					<Icon name="chevron" size={16} />
				</button>
			{/each}
		</div>
	{/if}

	<div class="add-wrap">
		<!-- A settings row like the connections above, not a lone filled button. -->
		<div class="card group">
			<button
				type="button"
				class="row link conn add-conn"
				aria-expanded={addMenu}
				aria-haspopup="menu"
				onclick={() => (addMenu = !addMenu)}
			>
				<span class="plus-tile" aria-hidden="true"><Icon name="plus" size={20} /></span>
				<span class="account"><span>{m.connection_add()}</span></span>
				<span class="chev" class:open={addMenu}><Icon name="chevron" size={16} /></span>
			</button>
		</div>
		{#if addMenu}
			<div class="menu" role="menu">
				<button type="button" role="menuitem" onclick={() => addServer('jellyfin')}>
					<ServerIcon kind="jellyfin" size={34} />
					<span class="account"
						><span>{m.connection_add_jellyfin()}</span><span class="sub"
							>{m.connection_add_jellyfin_hint()}</span
						></span
					>
				</button>
				<button type="button" role="menuitem" onclick={() => addServer('audiobookshelf')}>
					<ServerIcon kind="audiobookshelf" size={34} />
					<span class="account"
						><span>{m.connection_add_abs()}</span><span class="sub"
							>{m.connection_add_abs_hint()}</span
						></span
					>
				</button>
				<hr />
				<button type="button" role="menuitem" onclick={() => openAccount(null)}>
					<ServerIcon kind="hardcover" size={34} />
					<span class="account"
						><span>{m.connection_add_hardcover()}</span><span class="sub"
							>{m.connection_add_hardcover_hint()}</span
						></span
					>
				</button>
			</div>
		{/if}
	</div>
	{#if servers.some((c) => c.server?.expired)}<p class="hint">{m.server_expired_hint()}</p>{/if}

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
			<span id="theme-label">{m.settings_theme()}</span>
			<!-- Every theme shows both of its versions: light on the left, dark on the right. -->
			<div class="themes" role="radiogroup" aria-labelledby="theme-label">
				{#each THEMES as t (t.title)}
					{@const locked = t.locked && !themesUnlocked}
					<button
						type="button"
						role="radio"
						class="theme"
						class:on={activeTheme === t.title}
						aria-checked={activeTheme === t.title}
						aria-disabled={locked}
						title={locked ? m.settings_theme_locked() : undefined}
						onclick={() => !locked && settings.set('app_theme', t.title)}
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

	{#if !themesUnlocked}<p class="hint">{m.settings_theme_locked()}</p>{/if}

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

<HardcoverAccountSheet bind:open={showAccount} connection={editing} />
<AddServerSheet
	bind:open={showAddServer}
	kind={addKind}
	{reauth}
	onsaved={(c) => goto(resolve('/servers/[id]', { id: c.id }))}
/>
<ServerDetailsSheet
	bind:open={showDetails}
	connection={detailsFor}
	onreauth={(c) => {
		reauth = c;
		addKind = c.kind as ServerKind;
		showAddServer = true;
	}}
/>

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
	button.row {
		width: 100%;
		text-align: left;
		color: var(--fg);
	}
	.row.link:hover {
		color: var(--accent);
	}
	.account {
		display: grid;
		gap: 2px;
	}
	.sub {
		font: var(--text-paragraph-2);
		color: var(--fg-muted);
	}
	.hint.lead {
		margin: -4px 0 14px;
		padding: 0;
	}
	.group-title {
		margin: 22px 0 10px;
		font: var(--text-paragraph-2);
		font-weight: 600;
		color: var(--fg-muted);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.row.conn {
		justify-content: flex-start;
		padding: 16px 0;
	}
	.row.conn .account {
		flex: 1;
		min-width: 0;
	}
	.row.conn .sub {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.row.conn > :global(svg) {
		color: var(--fg-muted);
	}
	.status {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font: var(--text-paragraph-2);
		white-space: nowrap;
	}
	.status::before {
		content: '';
		width: 8px;
		height: 8px;
		border-radius: 50%;
	}
	.status.ok::before {
		background: #2fb463;
	}
	.status.bad {
		color: var(--danger);
	}
	.status.bad::before {
		background: var(--danger);
	}
	.add-wrap {
		position: relative;
		margin-top: 18px;
	}
	.add-conn {
		color: var(--accent);
	}
	.plus-tile {
		width: 40px;
		height: 40px;
		flex: none;
		border-radius: 25%;
		display: grid;
		place-items: center;
		background: var(--accent-soft);
		color: var(--accent);
	}
	.chev {
		display: grid;
		color: var(--fg-muted);
		transform: rotate(90deg);
		transition: transform 0.15s;
	}
	.chev.open {
		transform: rotate(-90deg);
	}
	.menu {
		position: absolute;
		top: calc(100% + 8px);
		left: 0;
		z-index: 5;
		width: min(340px, 100%);
		display: grid;
		padding: 6px;
		border-radius: 14px;
		background: var(--bg-sheet);
		border: 1px solid var(--sheet-edge);
		box-shadow:
			0 12px 32px rgba(20, 20, 40, 0.18),
			0 2px 6px rgba(20, 20, 40, 0.08);
	}
	.menu button {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 12px;
		border-radius: 10px;
		text-align: left;
		color: var(--fg);
	}
	.menu button:hover {
		background: var(--accent-soft);
	}
	.menu hr {
		border: 0;
		height: 1px;
		background: var(--border);
		margin: 4px 8px;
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
	progress {
		width: 100%;
		accent-color: var(--accent);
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
	.theme[aria-disabled='true'] {
		cursor: not-allowed;
	}
	.theme[aria-disabled='true'] .theme-name {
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
