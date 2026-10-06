<script lang="ts">
	import Sheet from './Sheet.svelte';
	import Switch from './Switch.svelte';
	import {
		DEFAULT_HARDCOVER_OPTIONS,
		connectionToken,
		removeConnection,
		saveConnection,
		type Connection
	} from '$lib/core/integrations/connections';
	import { HardcoverAuthError, hardcover } from '$lib/core/integrations/hardcover';
	import { toast } from './toast.svelte';
	import { m } from '$lib/paraglide/messages';

	let { open = $bindable(false), connection }: { open?: boolean; connection: Connection | null } =
		$props();

	const API_PAGE = 'https://hardcover.app/account/api';

	let token = $state('');
	let autoMatch = $state(DEFAULT_HARDCOVER_OPTIONS.autoMatch);
	let autoAdd = $state(DEFAULT_HARDCOVER_OPTIONS.autoAddWantToRead);
	/** Percent, 1..100, as Android's slider shows it. */
	let threshold = $state(Math.round(DEFAULT_HARDCOVER_OPTIONS.readingThreshold * 100));
	let tokenReadable = $state(true);
	let busy = $state(false);
	let error = $state<string | null>(null);

	$effect(() => {
		if (!open) return;
		const o = { ...DEFAULT_HARDCOVER_OPTIONS, ...connection?.hardcover };
		token = '';
		autoMatch = o.autoMatch;
		autoAdd = o.autoAddWantToRead;
		threshold = Math.max(1, Math.round(o.readingThreshold * 100));
		error = null;
		tokenReadable = true;
		if (connection) void connectionToken(connection).then((t) => (tokenReadable = !!t));
	});

	// An existing account keeps its token unless a new one is pasted.
	const needsToken = $derived(!connection || !tokenReadable);

	async function save() {
		error = null;
		const pasted = token.trim();
		if (needsToken && !pasted) {
			error = m.hardcover_token_required();
			return;
		}
		busy = true;
		try {
			let name = connection?.name ?? '';
			let accountId = connection?.accountId ?? null;
			if (pasted) {
				// Confirms the token works and names the account in the list.
				const me = await hardcover.me(pasted);
				name = me.username ?? m.hardcover_section();
				accountId = me.id;
			}
			const saved = await saveConnection({
				id: connection?.id,
				kind: 'hardcover',
				name,
				accountId,
				token: pasted || undefined,
				hardcover: {
					autoMatch,
					autoAddWantToRead: autoAdd,
					readingThreshold: threshold / 100
				}
			});
			if (pasted) toast.show(m.hardcover_account_saved({ name: saved.name }));
			open = false;
		} catch (err) {
			error =
				err instanceof HardcoverAuthError
					? m.hardcover_token_invalid()
					: err instanceof TypeError
						? m.hardcover_search_failed()
						: m.common_error({ message: String(err) });
		} finally {
			busy = false;
		}
	}

	async function remove() {
		if (!connection) return;
		await removeConnection(connection.id);
		open = false;
	}
</script>

<Sheet bind:open title={connection ? connection.name : m.hardcover_settings_title()}>
	<form
		class="form"
		onsubmit={(e) => {
			e.preventDefault();
			void save();
		}}
	>
		<section>
			<h3>{m.hardcover_api_access_section()}</h3>
			<div class="field">
				<input
					type="password"
					autocomplete="off"
					spellcheck="false"
					bind:value={token}
					placeholder={m.hardcover_api_token_placeholder()}
					aria-label={m.hardcover_api_access_section()}
					aria-invalid={!!error}
				/>
			</div>
			<p class="hint">
				{m.hardcover_api_access_hint()}
				<a href={API_PAGE} target="_blank" rel="noreferrer">hardcover.app/account/api</a>.
				{#if connection && tokenReadable}{m.hardcover_api_token_keep()}{/if}
			</p>
			{#if error}<p class="error" role="alert">{error}</p>{/if}
		</section>

		<section>
			<h3>{m.hardcover_automation_section()}</h3>
			<div class="card group">
				<div class="row">
					<label for="hc-match">{m.hardcover_auto_match_books()}</label>
					<Switch id="hc-match" checked={autoMatch} onchange={(v) => (autoMatch = v)} />
				</div>
				<div class="row">
					<label for="hc-want">{m.hardcover_auto_add_want_to_read()}</label>
					<Switch id="hc-want" checked={autoAdd} onchange={(v) => (autoAdd = v)} />
				</div>
			</div>
			<p class="hint">{m.hardcover_automation_hint()}</p>
		</section>

		<section>
			<h3>{m.hardcover_progress_tracking_section()}</h3>
			<div class="card group">
				<div class="row">
					<label for="hc-threshold">{m.hardcover_reading_threshold()}</label>
					<span class="value">{threshold}%</span>
				</div>
				<input
					id="hc-threshold"
					type="range"
					class="bp-range"
					min="1"
					max="100"
					step="1"
					style:--fill="{((threshold - 1) / 99) * 100}%"
					bind:value={threshold}
				/>
			</div>
			<p class="hint">{m.hardcover_progress_tracking_hint()}</p>
		</section>

		<div class="actions">
			{#if connection}
				<button type="button" class="btn danger" onclick={remove} disabled={busy}
					>{m.hardcover_remove_account()}</button
				>
			{/if}
			<button type="submit" class="btn primary" disabled={busy}
				>{busy ? m.hardcover_checking() : m.hardcover_save()}</button
			>
		</div>
	</form>
</Sheet>

<style>
	.form {
		display: grid;
		gap: 18px;
	}
	h3 {
		font: var(--text-h4);
		font-weight: 600;
		margin: 0 0 8px;
	}
	input[type='password'] {
		width: 100%;
	}
	/* A setting, not a scrubber: accent fill and an always-visible handle. */
	input[type='range'].bp-range {
		--played: var(--accent);
	}
	.bp-range::-webkit-slider-thumb {
		opacity: 1;
	}
	.bp-range::-moz-range-thumb {
		opacity: 1;
	}
	.group {
		padding: 4px 16px 14px;
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 10px 0;
		font: var(--text-subheading);
	}
	.row + .row {
		border-top: 1px solid var(--border);
	}
	.row label {
		cursor: pointer;
	}
	.value {
		font-variant-numeric: tabular-nums;
		color: var(--fg-muted);
	}
	.bp-range {
		width: 100%;
	}
	.hint {
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
		margin: 8px 4px 0;
	}
	.hint a {
		color: var(--accent);
	}
	.error {
		color: var(--danger);
		font: var(--text-paragraph-2);
		margin: 8px 4px 0;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
</style>
