<script lang="ts">
	import { untrack } from 'svelte';
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import ServerIcon from './ServerIcon.svelte';
	import {
		blockedAsMixedContent,
		buildServerUrl,
		fieldsFromUrl,
		splitPasted,
		type Scheme
	} from '$lib/core/integrations/address';
	import {
		ServerHttpError,
		UnreachableError,
		clientFor,
		jellyfin,
		type ServerAuth,
		type ServerKind,
		type ServerLogin,
		type ServerProbe
	} from '$lib/core/integrations/media-servers';
	import { saveServer, serverHeaders } from '$lib/core/integrations/servers';
	import { savedServerFor } from '$lib/core/integrations/server-sync';
	import type { SavedServer } from '$lib/core/api/integrations';
	import type { Connection } from '$lib/core/integrations/connections';
	import { m } from '$lib/paraglide/messages';
	import { isTauri } from '$lib/core/platform';

	let {
		open = $bindable(false),
		kind: initialKind = 'jellyfin',
		reauth = null,
		restoreHostId = null,
		onsigningin,
		onsaved
	}: {
		open?: boolean;
		kind?: ServerKind;
		/** Sign in again to this server, prefilled. */
		reauth?: Connection | null;
		/**
		 * A streamed book's server that isn't on this device: filled in from the
		 * account's saved copy when there is one, asking only for the password.
		 */
		restoreHostId?: string | null;
		/** Inside the click that starts signing in (password or Quick Connect). */
		onsigningin?: () => void;
		onsaved?: (c: Connection) => void;
	} = $props();

	// Per instance: the player mounts one beside the page's own.
	const uid = $props.id();

	// The desktop app sends requests natively: CORS and mixed content don't apply.
	const desktop = isTauri();

	type Step = 'address' | 'headers' | 'signin' | 'quick' | 'unreachable';
	const QC_INTERVAL_MS = 5000;
	const QC_MAX_POLLS = 200;

	let step = $state<Step>('address');
	let kind = $state<ServerKind>('jellyfin');
	let scheme = $state<Scheme>('https');
	let host = $state('');
	let port = $state('');
	let headers = $state<{ name: string; value: string }[]>([]);
	let headersOpen = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);
	let probe = $state<ServerProbe | null>(null);
	let url = $state('');
	let name = $state('');
	let username = $state('');
	let password = $state('');
	let qcCode = $state<string | null>(null);
	let qcStatus = $state<'requesting' | 'waiting' | 'signing-in'>('requesting');
	let qcRun = 0;
	let mixedContent = $state(false);
	let unreachableDetail = $state('');
	/** The account's saved server this form was filled in from. */
	let restored = $state<SavedServer | null>(null);
	/** Looking up and reaching the saved server: the form waits instead of flashing the address step. */
	let restoring = $state<string | null>(null);
	/** The saved server's headers that came without a value: the account never keeps them. */
	let askHeaders = $state<Set<string>>(new Set());
	/** Each opening, so a late saved-server lookup can't fill a form opened since. */
	let opening = 0;

	$effect(() => {
		if (!open) {
			qcRun++;
			opening++;
			return;
		}
		step = 'address';
		error = null;
		probe = null;
		busy = false;
		password = '';
		qcCode = null;
		restoring = null;
		askHeaders = new Set();
		if (reauth?.server) {
			restored = null;
			kind = reauth.kind as ServerKind;
			const f = fieldsFromUrl(reauth.server.url);
			scheme = f.scheme;
			host = f.host;
			port = f.port;
			name = reauth.name;
			username = reauth.server.username ?? '';
			void serverHeaders(reauth).then((h) => {
				headers = Object.entries(h).map(([n, v]) => ({ name: n, value: v }));
				headersOpen = headers.length > 0;
				void connect();
			});
		} else {
			kind = initialKind;
			scheme = 'https';
			host = '';
			port = '';
			name = '';
			username = '';
			headers = [];
			headersOpen = false;
			restored = null;
			if (restoreHostId) void restore(restoreHostId, initialKind);
		}
	});

	/** Fill in the account's saved server and go on to sign-in; else leave the form empty. */
	async function restore(hostId: string, k: ServerKind) {
		const run = ++opening;
		busy = true;
		restoring = '';
		const saved = await savedServerFor(hostId, k);
		if (run !== opening || !open) return;
		busy = false;
		if (!saved) {
			restoring = null;
			return;
		}
		restored = saved;
		restoring = fieldsFromUrl(saved.url).host;
		const f = fieldsFromUrl(saved.url);
		scheme = f.scheme;
		host = f.host;
		port = f.port || (saved.port ? String(saved.port) : '');
		username = saved.username ?? '';
		headers = Object.entries(saved.headers).map(([n, v]) => ({ name: n, value: v }));
		headersOpen = headers.length > 0;
		askHeaders = new Set(headers.filter((h) => !h.value).map((h) => h.name));
		// The server can't be reached without its headers' values: they're asked
		// for first, along with the password, as on iOS.
		if (askHeaders.size) {
			restoring = null;
			step = 'headers';
			return;
		}
		await connect();
		if (run === opening) restoring = null;
	}

	/** Connect with the header values just typed, then sign in when the password is in. */
	async function connectWithHeaders() {
		onsigningin?.();
		await connect();
		if (step === 'signin' && probe?.password && username.trim() && password) await signIn();
	}

	const headerMap = $derived(
		Object.fromEntries(
			headers.map((h) => [h.name.trim(), h.value] as const).filter(([n, v]) => n && v)
		)
	);
	const builtUrl = $derived(buildServerUrl({ scheme, host, port }));
	const auth = (token: string | null = null): ServerAuth => ({ url, token, headers: headerMap });
	const title = $derived(
		step === 'quick'
			? m.server_quick_connect()
			: step === 'unreachable'
				? desktop
					? m.server_unreachable_title_desktop()
					: m.server_unreachable_title()
				: reauth || restoring !== null || restored
					? m.server_sign_in_again()
					: m.server_add_title()
	);

	function onHostBlur() {
		const f = splitPasted({ scheme, host, port });
		scheme = f.scheme;
		host = f.host;
		port = f.port;
	}

	/**
	 * Probe as the chosen type. A 404 usually means the other type was picked
	 * (Jellyfin and Audiobookshelf share nothing), so try that before failing.
	 */
	async function probeEitherKind(): Promise<ServerProbe> {
		try {
			return await clientFor(kind).probe(auth());
		} catch (err) {
			if (reauth || restored || !(err instanceof ServerHttpError) || err.status !== 404) throw err;
			const other: ServerKind = kind === 'jellyfin' ? 'audiobookshelf' : 'jellyfin';
			try {
				const found = await clientFor(other).probe(auth());
				kind = other;
				return found;
			} catch {
				throw new ServerHttpError(404, m.server_not_found());
			}
		}
	}

	async function connect() {
		error = null;
		if (!builtUrl) {
			error = m.server_invalid_address();
			return;
		}
		url = builtUrl;
		busy = true;
		try {
			probe = await probeEitherKind();
			if (!reauth) name = probe.name;
			step = 'signin';
		} catch (err) {
			if (err instanceof UnreachableError) {
				mixedContent = blockedAsMixedContent(url);
				unreachableDetail = err.detail;
				step = 'unreachable';
			} else if (err instanceof ServerHttpError) error = err.message;
			else error = m.common_error({ message: String(err) });
		} finally {
			busy = false;
		}
	}

	async function finish(login: ServerLogin) {
		const saved = await saveServer({
			kind,
			url,
			name: name.trim() || login.name || probe?.name || new URL(url).hostname,
			login,
			probeStableId: probe?.stableId ?? null,
			headers: headerMap,
			replacingId: reauth?.id,
			hostId: restored?.hostId
		});
		open = false;
		onsaved?.(saved);
	}

	async function signIn() {
		onsigningin?.();
		error = null;
		busy = true;
		try {
			await finish(await clientFor(kind).login(auth(), username.trim(), password));
		} catch (err) {
			if (err instanceof ServerHttpError && err.status === 401) error = m.server_wrong_password();
			else if (err instanceof UnreachableError) {
				unreachableDetail = err.detail;
				step = 'unreachable';
			} else if (err instanceof ServerHttpError) error = err.message;
			else error = m.common_error({ message: String(err) });
		} finally {
			busy = false;
		}
	}

	const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

	async function quickConnect() {
		onsigningin?.();
		const run = ++qcRun;
		step = 'quick';
		error = null;
		qcCode = null;
		qcStatus = 'requesting';
		try {
			const { code, secret } = await jellyfin.quickConnectInitiate(auth());
			if (run !== qcRun) return;
			qcCode = code;
			qcStatus = 'waiting';
			for (let i = 0; i < QC_MAX_POLLS; i++) {
				await sleep(QC_INTERVAL_MS);
				if (run !== qcRun) return;
				if (await jellyfin.quickConnectPoll(auth(), secret)) {
					qcStatus = 'signing-in';
					const login = await jellyfin.quickConnectExchange(auth(), secret);
					if (run !== qcRun) return;
					await finish(login);
					return;
				}
			}
			error = m.server_qc_timeout();
		} catch (err) {
			if (run !== qcRun) return;
			error =
				err instanceof ServerHttpError && err.message === 'NO_CODE'
					? m.server_qc_no_code()
					: m.server_qc_failed();
		}
	}

	function backToSignIn() {
		qcRun++;
		step = 'signin';
	}

	async function copyCode() {
		if (qcCode) await navigator.clipboard?.writeText(qcCode).catch(() => undefined);
	}

	// On reaching sign-in, focus the first field still to fill: the password
	// when the username is already in (restored from the account, or signing
	// in again). Read once, so typing a username doesn't move the focus.
	const focusWhen = (want: (filled: boolean) => boolean) => (el: HTMLInputElement) => {
		if (want(untrack(() => !!username.trim()))) el.focus();
	};

	const webOrigin = typeof location !== 'undefined' ? location.origin : '';
</script>

<Sheet bind:open {title} onclose={() => qcRun++}>
	{#if restoring !== null}
		<p class="hint restoring" role="status">
			{restoring ? m.server_restoring({ host: restoring }) : m.hardcover_checking()}
		</p>
	{:else if step === 'address'}
		<form
			class="form"
			onsubmit={(e) => {
				e.preventDefault();
				void connect();
			}}
		>
			{#if !reauth && !restored}
				<div class="types" role="radiogroup" aria-label={m.server_type()}>
					{#each ['jellyfin', 'audiobookshelf'] as const as k (k)}
						<button
							type="button"
							role="radio"
							aria-checked={kind === k}
							class="type"
							class:on={kind === k}
							onclick={() => (kind = k)}
						>
							<ServerIcon kind={k} size={34} />
							<span>{k === 'jellyfin' ? m.server_jellyfin() : m.server_audiobookshelf()}</span>
						</button>
					{/each}
				</div>
			{/if}

			<div class="field">
				<label for="{uid}-host">{m.server_address()}</label>
				<div class="address">
					<select bind:value={scheme} aria-label={m.server_connection_type()}>
						<option value="https">https://</option>
						<option value="http">http://</option>
					</select>
					<input
						id="{uid}-host"
						bind:value={host}
						onblur={onHostBlur}
						autocomplete="url"
						autocapitalize="off"
						spellcheck="false"
						placeholder={kind === 'jellyfin'
							? 'jellyfin.example.com'
							: 'audiobookshelf.example.com'}
					/>
					<input
						class="port"
						bind:value={port}
						inputmode="numeric"
						aria-label={m.server_port()}
						placeholder={kind === 'jellyfin' ? '8096' : '13378'}
					/>
				</div>
				<p class="hint">{m.server_address_hint()}</p>
			</div>

			<div class="headers">
				<button
					type="button"
					class="headers-toggle"
					aria-expanded={headersOpen}
					onclick={() => (headersOpen = !headersOpen)}
				>
					<span class="stack">
						<span>{m.server_headers()}</span>
						<span class="hint">{m.server_headers_hint()}</span>
					</span>
					<span class="chev" class:up={headersOpen}><Icon name="chevron" size={16} /></span>
				</button>
				{#if headersOpen}
					<div class="header-rows">
						{#each headers as h, i (i)}
							<div class="header-row">
								<input
									bind:value={h.name}
									placeholder={m.server_header_name()}
									aria-label={m.server_header_name()}
								/>
								<input
									bind:value={h.value}
									type="password"
									placeholder={m.server_header_value()}
									aria-label={m.server_header_value()}
								/>
								<button
									type="button"
									class="btn icon"
									aria-label={m.item_delete()}
									onclick={() => (headers = headers.filter((_, j) => j !== i))}
									><Icon name="close" size={16} /></button
								>
							</div>
						{/each}
						<button
							type="button"
							class="btn chip add-header"
							onclick={() => (headers = [...headers, { name: '', value: '' }])}
							><Icon name="plus" size={14} />{m.server_add_header()}</button
						>
					</div>
				{/if}
			</div>

			{#if error}<p class="error" role="alert">{error}</p>{/if}
			<div class="actions">
				<button type="button" class="btn" onclick={() => (open = false)}>{m.common_cancel()}</button
				>
				<button type="submit" class="btn primary" disabled={busy || !builtUrl}
					>{busy ? m.hardcover_checking() : m.server_connect()}</button
				>
			</div>
		</form>
	{:else if step === 'headers'}
		<form
			class="form"
			onsubmit={(e) => {
				e.preventDefault();
				void connectWithHeaders();
			}}
		>
			<div class="found">
				<ServerIcon {kind} size={40} />
				<span class="stack grow">
					<strong>{host}</strong>
					<span class="hint"
						>{builtUrl} · {kind === 'jellyfin'
							? m.server_jellyfin()
							: m.server_audiobookshelf()}</span
					>
				</span>
			</div>

			<div class="field">
				<span class="label">{m.server_headers()}</span>
				{#each headers as h, i (i)}
					{#if askHeaders.has(h.name)}
						<label class="hint" for="{uid}-header-{i}">{h.name}</label>
						<input
							id="{uid}-header-{i}"
							type="password"
							bind:value={h.value}
							placeholder={m.server_header_value()}
							autocapitalize="off"
							spellcheck="false"
							{@attach (el) => {
								if (untrack(() => headers.findIndex((x) => askHeaders.has(x.name))) === i)
									el.focus();
							}}
						/>
					{/if}
				{/each}
				<p class="hint">{m.server_saved_headers_hint()}</p>
			</div>

			<div class="field">
				<label for="{uid}-user">{m.server_username()}</label>
				<input id="{uid}-user" bind:value={username} autocomplete="username" autocapitalize="off" />
			</div>
			<div class="field">
				<label for="{uid}-pass">{m.server_password()}</label>
				<input
					id="{uid}-pass"
					type="password"
					bind:value={password}
					autocomplete="current-password"
				/>
			</div>

			{#if error}<p class="error" role="alert">{error}</p>{/if}
			<button
				type="submit"
				class="btn primary wide"
				disabled={busy || headers.some((h) => askHeaders.has(h.name) && !h.value.trim())}
				>{busy ? m.hardcover_checking() : m.server_sign_in()}</button
			>
		</form>
	{:else if step === 'signin' && probe}
		<form
			class="form"
			onsubmit={(e) => {
				e.preventDefault();
				void signIn();
			}}
		>
			<div class="found">
				<ServerIcon {kind} size={40} />
				<span class="stack grow">
					<strong>{probe.name}</strong>
					<span class="hint"
						>{url}{probe.version
							? ` · ${kind === 'jellyfin' ? m.server_jellyfin() : m.server_audiobookshelf()} ${probe.version}`
							: ''}</span
					>
				</span>
				<button type="button" class="btn chip" onclick={() => (step = 'address')}
					>{m.server_change_address()}</button
				>
			</div>

			{#if restored}<p class="hint">{m.server_restored_hint()}</p>{/if}

			<div class="field">
				<label for="{uid}-name">{m.server_name_label()}</label>
				<input id="{uid}-name" bind:value={name} />
			</div>

			{#if probe.password}
				<div class="field">
					<label for="{uid}-user">{m.server_username()}</label>
					<input
						id="{uid}-user"
						bind:value={username}
						autocomplete="username"
						autocapitalize="off"
						{@attach focusWhen((filled) => !filled)}
					/>
				</div>
				<div class="field">
					<label for="{uid}-pass">{m.server_password()}</label>
					<input
						id="{uid}-pass"
						type="password"
						bind:value={password}
						autocomplete="current-password"
						{@attach focusWhen((filled) => filled)}
					/>
				</div>
				{#if error}<p class="error" role="alert">{error}</p>{/if}
				<button
					type="submit"
					class="btn primary wide"
					disabled={busy || !username.trim() || !password}
					>{busy ? m.hardcover_checking() : m.server_sign_in()}</button
				>
			{:else}
				<p class="hint">{m.server_sso_only()}</p>
			{/if}

			{#if probe.quickConnect}
				<div class="or"><span></span>{m.server_or()}<span></span></div>
				<button type="button" class="btn soft wide" onclick={quickConnect}
					><Icon name="queue" size={18} />{m.server_use_quick_connect()}</button
				>
			{/if}
		</form>
	{:else if step === 'quick'}
		<div class="form">
			<p>{m.server_qc_awaiting()}</p>
			<div class="code-box">
				<span class="label">{m.server_qc_code_label()}</span>
				{#if qcCode}
					<div class="code" aria-label={qcCode.split('').join(' ')}>
						{#each qcCode.split('') as d, i (i)}<span>{d}</span>{/each}
					</div>
					<button type="button" class="btn soft" onclick={copyCode}>{m.server_qc_copy()}</button>
				{/if}
				<span class="hint" role="status">
					{qcStatus === 'requesting'
						? m.server_qc_requesting()
						: qcStatus === 'signing-in'
							? m.server_qc_signing_in()
							: m.server_qc_waiting()}
				</span>
			</div>
			{#if error}<p class="error" role="alert">{error}</p>{/if}
			<h3>{m.server_qc_how()}</h3>
			<ol class="steps">
				<li><span>1</span>{m.server_qc_step_open({ url })}</li>
				<li><span>2</span>{m.server_qc_step_sign_in()}</li>
				<li><span>3</span>{m.server_qc_step_menu()}</li>
				<li><span>4</span>{m.server_qc_step_enter()}</li>
			</ol>
			<div class="actions">
				<button type="button" class="btn" onclick={backToSignIn}>{m.hardcover_back()}</button>
			</div>
		</div>
	{:else if step === 'unreachable'}
		<div class="form">
			<div class="warn">
				<Icon name="close" size={18} />
				<p>
					<strong>{url}</strong>
					{desktop
						? m.server_unreachable_body_desktop()
						: mixedContent
							? m.server_unreachable_mixed()
							: m.server_unreachable_body()}
				</p>
			</div>
			{#if unreachableDetail}
				<p class="detail">
					<span>{m.server_unreachable_detail()}</span> <code>{unreachableDetail}</code>
				</p>
			{/if}
			{#if !desktop}
				<h3>{m.server_unreachable_fixes()}</h3>
				<ul class="fixes">
					{#if !url.startsWith('https://')}
						<li><strong>{m.server_fix_https()}</strong><span>{m.server_fix_https_hint()}</span></li>
					{/if}
					<li>
						<strong>{m.server_fix_cors()}</strong><span
							>{m.server_fix_cors_hint({ origin: webOrigin })}</span
						>
					</li>
					<li>
						<strong>{m.server_fix_desktop()}</strong><span>{m.server_fix_desktop_hint()}</span>
					</li>
				</ul>
			{/if}
			<div class="actions">
				<button type="button" class="btn" onclick={() => (step = 'address')}
					>{m.server_change_address()}</button
				>
				<button type="button" class="btn primary" onclick={connect} disabled={busy}
					>{m.server_try_again()}</button
				>
			</div>
		</div>
	{/if}
</Sheet>

<style>
	/* One shrinkable column: inputs never push the sheet wider than its frame. */
	.form {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 16px;
		min-width: 0;
	}
	.types {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}
	.type {
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 56px;
		padding: 0 12px;
		border-radius: 12px;
		border: 2px solid transparent;
		background: var(--bg-sunken);
		color: var(--fg);
		font-weight: 600;
		text-align: left;
	}
	.type span:last-child {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.type.on {
		background: var(--bg-elev);
		border-color: var(--accent);
	}
	.address {
		display: flex;
		gap: 8px;
	}
	.address select {
		padding: 0 8px;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--bg-elev);
		color: var(--fg);
	}
	.address input {
		flex: 1 1 0;
		width: 0;
		min-width: 0;
	}
	.address select {
		flex: none;
	}
	.address .port {
		flex: 0 0 76px;
		width: 76px;
		text-align: center;
	}
	.restoring {
		margin: 8px 0 16px;
	}
	.hint {
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
		margin: 0;
	}
	.headers {
		border: 1px solid var(--border);
		border-radius: 12px;
		background: var(--bg-elev);
	}
	.headers-toggle {
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 48px;
		padding: 6px 14px;
		color: var(--fg);
		text-align: left;
	}
	.chev {
		display: grid;
		transform: rotate(90deg);
		transition: transform 0.15s;
		color: var(--fg-muted);
	}
	.chev.up {
		transform: rotate(-90deg);
	}
	.stack {
		display: grid;
		gap: 2px;
		min-width: 0;
	}
	.grow {
		flex: 1;
	}
	.header-rows {
		padding: 0 14px 14px;
		display: grid;
		gap: 8px;
	}
	.header-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
		gap: 8px;
	}
	.header-row input {
		min-width: 0;
		padding: 8px 10px;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--bg);
		color: var(--fg);
	}
	.add-header {
		justify-self: start;
	}
	.found {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 12px;
		border-radius: 12px;
		border: 1px solid var(--border);
		background: var(--bg-elev);
	}
	.found .hint {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.or {
		display: flex;
		align-items: center;
		gap: 12px;
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
	}
	.or span {
		flex: 1;
		height: 1px;
		background: var(--border);
	}
	.soft {
		background: var(--accent-soft);
		color: var(--accent);
		font-weight: 600;
	}
	.wide {
		width: 100%;
		justify-content: center;
	}
	.error {
		color: var(--danger);
		font: var(--text-paragraph-2);
		margin: 0;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		flex-wrap: wrap;
	}
	.code-box {
		display: grid;
		justify-items: center;
		gap: 12px;
		padding: 20px 16px;
		border-radius: 14px;
		border: 1px solid var(--border);
		background: var(--bg-elev);
	}
	.label {
		font: var(--text-caption);
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--fg-muted);
	}
	.code {
		display: flex;
		gap: 8px;
	}
	.code span {
		width: 44px;
		height: 56px;
		border-radius: 10px;
		background: var(--bg-sunken);
		display: grid;
		place-items: center;
		font:
			600 28px/1 ui-monospace,
			Menlo,
			monospace;
	}
	h3 {
		margin: 0;
		font: var(--text-h4);
	}
	.steps {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 10px;
		font: var(--text-paragraph-2);
	}
	.steps li {
		display: flex;
		gap: 12px;
		align-items: baseline;
	}
	.steps li span {
		flex: none;
		width: 24px;
		height: 24px;
		border-radius: 50%;
		background: var(--accent-soft);
		color: var(--accent);
		display: grid;
		place-items: center;
		font-weight: 600;
		font-size: 13px;
	}
	.warn {
		display: flex;
		gap: 10px;
		padding: 14px;
		border-radius: 12px;
		background: color-mix(in srgb, var(--danger) 12%, transparent);
		color: var(--fg);
	}
	.warn :global(svg) {
		color: var(--danger);
		flex: none;
		margin-top: 2px;
	}
	.warn p {
		margin: 0;
		font: var(--text-paragraph-2);
		overflow-wrap: anywhere;
	}
	.detail {
		margin: 0;
		font: var(--text-paragraph-2);
		color: var(--fg-muted);
		overflow-wrap: anywhere;
	}
	.detail code {
		font-family: ui-monospace, Menlo, monospace;
		font-size: 12px;
		color: var(--fg);
	}
	.fixes {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 8px;
	}
	.fixes li {
		display: grid;
		gap: 2px;
		padding: 12px 14px;
		border-radius: 12px;
		border: 1px solid var(--border);
		background: var(--bg-elev);
		font: var(--text-paragraph-2);
	}
	.fixes span {
		color: var(--fg-muted);
	}
</style>
