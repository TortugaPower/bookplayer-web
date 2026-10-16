<script lang="ts">
	import { resolve } from '$app/paths';
	import Sheet from './Sheet.svelte';
	import ServerIcon from './ServerIcon.svelte';
	import { removeServer, serverHeaders, updateServer } from '$lib/core/integrations/servers';
	import type { Connection } from '$lib/core/integrations/connections';
	import { m } from '$lib/paraglide/messages';

	let {
		open = $bindable(false),
		connection,
		onreauth
	}: {
		open?: boolean;
		connection: Connection | null;
		onreauth: (c: Connection) => void;
	} = $props();

	let name = $state('');
	let headerCount = $state(0);
	let confirmRemove = $state(false);

	$effect(() => {
		if (!open || !connection) return;
		name = connection.name;
		confirmRemove = false;
		void serverHeaders(connection).then((h) => (headerCount = Object.keys(h).length));
	});

	async function rename() {
		const next = name.trim();
		if (!connection || !next || next === connection.name) return;
		await updateServer(connection.id, { name: next });
	}

	async function remove() {
		if (!connection) return;
		await removeServer(connection.id);
		open = false;
	}

	const typeLabel = $derived(
		connection?.kind === 'jellyfin' ? m.server_jellyfin() : m.server_audiobookshelf()
	);
</script>

<Sheet bind:open title={m.server_details_title()}>
	{#if connection?.server}
		<div class="wrap">
			<div class="head">
				<ServerIcon kind={connection.kind} size={44} />
				<div class="stack">
					<strong>{connection.name}</strong>
					<span class="muted">{typeLabel}</span>
				</div>
				{#if connection.server.expired}
					<span class="status bad">{m.server_status_expired()}</span>
				{:else}
					<span class="status ok">{m.server_status_connected()}</span>
				{/if}
			</div>

			<div class="field">
				<label for="server-rename">{m.server_name_label()}</label>
				<input id="server-rename" bind:value={name} onblur={rename} />
			</div>

			<dl>
				<dt>{m.server_url_label()}</dt>
				<dd>{connection.server.url}</dd>
				<dt>{m.server_username()}</dt>
				<dd>{connection.server.username ?? m.server_anonymous()}</dd>
				<dt>{m.server_headers()}</dt>
				<dd>{headerCount ? m.server_headers_count({ count: headerCount }) : m.server_none()}</dd>
			</dl>

			<div class="actions">
				<a
					class="btn primary"
					href={resolve('/servers/[id]', { id: connection.id })}
					onclick={() => (open = false)}>{m.server_browse()}</a
				>
				<button
					type="button"
					class="btn"
					onclick={() => {
						open = false;
						onreauth(connection!);
					}}>{m.server_sign_in_again()}</button
				>
			</div>

			<div class="danger-zone">
				{#if confirmRemove}
					<p class="muted">{m.server_remove_confirm()}</p>
					<div class="actions">
						<button type="button" class="btn" onclick={() => (confirmRemove = false)}
							>{m.common_cancel()}</button
						>
						<button type="button" class="btn danger" onclick={remove}>{m.server_remove()}</button>
					</div>
				{:else}
					<button type="button" class="btn danger" onclick={() => (confirmRemove = true)}
						>{m.server_remove()}</button
					>
				{/if}
			</div>
		</div>
	{/if}
</Sheet>

<style>
	.wrap {
		display: grid;
		gap: 16px;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	.stack {
		flex: 1;
		display: grid;
		gap: 2px;
		min-width: 0;
	}
	.status {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font: var(--text-paragraph-2);
	}
	.status::before {
		content: '';
		width: 8px;
		height: 8px;
		border-radius: 50%;
	}
	.ok::before {
		background: #2fb463;
	}
	.bad {
		color: var(--danger);
	}
	.bad::before {
		background: var(--danger);
	}
	dl {
		margin: 0;
		display: grid;
		grid-template-columns: 110px minmax(0, 1fr);
		gap: 10px 16px;
		padding: 14px 16px;
		border-radius: 12px;
		border: 1px solid var(--border);
		background: var(--bg-elev);
		font: var(--text-paragraph-2);
	}
	dt {
		color: var(--fg-muted);
	}
	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.actions {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}
	a.btn {
		text-decoration: none;
	}
	.danger-zone {
		border-top: 1px solid var(--border);
		padding-top: 14px;
		display: grid;
		gap: 10px;
	}
	.danger-zone p {
		margin: 0;
		font: var(--text-paragraph-2);
	}
</style>
