<script lang="ts">
	import Icon from '$lib/components/Icon.svelte';
	import HardcoverAccountSheet from '$lib/components/HardcoverAccountSheet.svelte';
	import AddServerSheet from '$lib/components/AddServerSheet.svelte';
	import ServerDetailsSheet from '$lib/components/ServerDetailsSheet.svelte';
	import ServerIcon from '$lib/components/ServerIcon.svelte';
	import { listServers } from '$lib/core/integrations/servers';
	import type { ServerKind } from '$lib/core/integrations/media-servers';
	import {
		connectionToken,
		listConnections,
		onConnectionsChange,
		type Connection
	} from '$lib/core/integrations/connections';
	import { integrationsIntent } from '$lib/state/integrations.svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { m } from '$lib/paraglide/messages';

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

	// Arriving from "Server not connected" → Connect: open the add flow for that type.
	$effect(() => {
		const add = integrationsIntent.add;
		if (!add) return;
		integrationsIntent.add = null;
		addServer(add);
	});

	const host = (url: string) => {
		try {
			return new URL(url).host;
		} catch {
			return url;
		}
	};
</script>

<svelte:head><title>{m.settings_integrations()} · {m.app_name()}</title></svelte:head>

<!-- Hardcover accounts and Jellyfin / Audiobookshelf servers, laid out like Settings. -->
<div class="settings">
	<h1 class="page-title">{m.settings_integrations()}</h1>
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
	.page-title {
		margin: 4px 0 8px;
	}
	.hint.lead {
		margin: 0 0 20px;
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
	/* Beats `button.row`'s text color: the add row reads as an action. */
	.row.add-conn {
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
</style>
