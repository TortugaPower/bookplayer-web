<script lang="ts">
	import { tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { authApi } from '$lib/core/api/auth';
	import { ApiError } from '$lib/core/api/client';
	import { auth } from '$lib/core/auth/service';
	import { addPasskeyToAccount } from '$lib/core/auth/passkey';
	import { addPasskeyInBrowser } from '$lib/core/auth/desktop';
	import { ADD_PASSKEY_PARAM } from '$lib/core/auth/handoff';
	import { session } from '$lib/state/session.svelte';
	import { player } from '$lib/state/player.svelte';
	import { toast } from '$lib/components/toast.svelte';
	import { m } from '$lib/paraglide/messages';
	import SyncQueueSheet from '$lib/components/SyncQueueSheet.svelte';
	import Sheet from '$lib/components/Sheet.svelte';
	import { can, currentSubscription, type Entitlement } from '$lib/core/auth/tier';
	import { isWebPurchase, storePageOf } from '$lib/core/billing/revenuecat';
	import { isTauri, openExternal } from '$lib/core/platform';
	import { Tier } from '$lib/core/types';
	import { openUpgrade } from '$lib/state/upgrade.svelte';

	let passkeys = $state<{ id_passkey: string; device_name: string; created_at: string }[]>([]);
	let busy = $state(false);
	let showQueue = $state(false);

	/**
	 * The in-app confirmation sheet. With no `action` it is a notice that only
	 * closes; otherwise `run` happens after the person confirms.
	 */
	let ask = $state<{
		title: string;
		message: string;
		action?: string;
		run?: () => Promise<void>;
	} | null>(null);
	let askOpen = $state(false);
	function openAsk(next: NonNullable<typeof ask>) {
		ask = next;
		askOpen = true;
	}
	async function confirmAsk() {
		const run = ask?.run;
		askOpen = false;
		await run?.();
	}

	/** `keepOnError`: a refresh that fails leaves the list as it is. */
	async function load(keepOnError = false) {
		if (!session.signedIn) return;
		try {
			passkeys = await authApi.listPasskeys();
		} catch {
			if (!keepOnError) passkeys = [];
		}
	}
	$effect(() => {
		void load();
	});

	/** The desktop app adds passkeys in the browser (it can't hold one for the web app's origin). */
	const desktopApp = isTauri();
	/** In the browser, opened by the desktop app's Add. */
	let fromDesktop = false;
	/** Desktop: Add sent someone to the browser, so a return to the app may bring a new passkey. */
	let addingInBrowser = false;
	let passkeysHeading = $state<HTMLElement>();
	let addButton = $state<HTMLButtonElement>();

	// Desktop: back from adding one in the browser, show it.
	$effect(() => {
		if (!desktopApp) return;
		const refresh = () => {
			if (addingInBrowser) void load(true);
		};
		window.addEventListener('focus', refresh);
		return () => window.removeEventListener('focus', refresh);
	});

	// In the browser, sent by the desktop app: bring the passkeys up and start adding
	// one, for the account the app is signed in to.
	let askedHandled = false;
	$effect(() => {
		const wanted = page.url.searchParams.get(ADD_PASSKEY_PARAM);
		const account = session.account;
		if (askedHandled || desktopApp || !wanted || !account) return;
		askedHandled = true;
		// Off the URL, so a reload doesn't start it again.
		void goto(resolve('/account'), { replaceState: true, keepFocus: true, noScroll: true });
		void tick().then(() => {
			passkeysHeading?.scrollIntoView({ block: 'center' });
			addButton?.focus();
			if (wanted === account.id) {
				fromDesktop = true;
				void addPasskey(true);
			} else toast.show(m.account_passkey_other_account(), 'error', { ms: 8000 });
		});
	});

	/** `auto`: started by the page, not a click. */
	async function addPasskey(auto = false) {
		if (!session.account) return;
		if (desktopApp) {
			try {
				await addPasskeyInBrowser(session.account.id);
				addingInBrowser = true;
				toast.show(m.account_passkey_in_browser());
			} catch (err) {
				toast.show(
					m.common_error({ message: err instanceof Error ? err.message : String(err) }),
					'error'
				);
			}
			return;
		}
		busy = true;
		try {
			await addPasskeyToAccount(session.account.email);
			await load();
			if (fromDesktop) toast.show(m.account_passkey_added_desktop(), 'info', { ms: 6000 });
		} catch (err) {
			// excludeCredentials matched: this authenticator already holds a passkey for the account
			if (err instanceof DOMException && err.name === 'InvalidStateError') {
				toast.show(m.account_passkey_exists(), 'error');
				return;
			}
			// Started by the page: a browser that wants a click first, or a cancel. The Add
			// button is the way on: focused again once enabled, as disabling it moved focus off.
			if (auto && err instanceof DOMException && err.name === 'NotAllowedError') {
				busy = false;
				await tick();
				addButton?.focus();
				return;
			}
			toast.show(
				m.common_error({ message: err instanceof Error ? err.message : String(err) }),
				'error'
			);
		} finally {
			busy = false;
		}
	}

	// The server decides whether this is the last way to sign in: it also counts Apple and Google.
	function removePasskey(id: string, name: string) {
		openAsk({
			title: m.account_passkey_remove_title(),
			message: m.account_passkey_remove_confirm({ name }),
			action: m.account_passkey_remove(),
			run: () => doRemovePasskey(id)
		});
	}

	async function doRemovePasskey(id: string) {
		busy = true;
		try {
			await authApi.deletePasskey(id);
			await load();
		} catch (err) {
			if (err instanceof ApiError && err.status === 403) {
				toast.show(m.account_passkey_last(), 'error');
				return;
			}
			toast.show(
				m.common_error({ message: err instanceof Error ? err.message : String(err) }),
				'error'
			);
		} finally {
			busy = false;
		}
	}

	async function signOut() {
		busy = true;
		try {
			await player.unload();
			await auth.logout();
			await goto(resolve('/login'));
		} finally {
			busy = false;
		}
	}

	async function deleteAccount() {
		// Deleting the account doesn't reach RevenueCat, so a web subscription
		// would keep renewing, and this page is the only way to its billing page.
		const account = session.account;
		const plan =
			sub ?? (account ? await currentSubscription(account.revenuecatId ?? account.id) : null);
		if (plan?.willRenew && isWebPurchase(plan)) {
			openAsk({ title: m.account_delete(), message: m.account_delete_cancel_first() });
			return;
		}
		openAsk({
			title: m.account_delete(),
			message: m.account_delete_confirm(),
			action: m.account_delete(),
			run: doDeleteAccount
		});
	}

	async function doDeleteAccount() {
		busy = true;
		try {
			await player.unload();
			await auth.deleteAccount();
			await goto(resolve('/login'));
		} catch (err) {
			toast.show(
				m.common_error({ message: err instanceof Error ? err.message : String(err) }),
				'error'
			);
		} finally {
			busy = false;
		}
	}

	/** Where the current plan was bought and when it renews; null while unknown. */
	let sub = $state<Entitlement | null>(null);
	$effect(() => {
		const account = session.account;
		// Re-read when the tier moves, and on returning from the billing page.
		void session.tier;
		void session.billingChecks;
		if (!account) return;
		let stale = false;
		void currentSubscription(account.revenuecatId ?? account.id).then((e) => {
			if (!stale) sub = e;
		});
		return () => (stale = true);
	});

	const paid = $derived(session.tier === Tier.PRO || session.tier === Tier.LITE);
	const storePage = $derived(paid && sub ? storePageOf(sub) : null);
	const store = $derived(
		storePage && {
			url: storePage.url,
			name: storePage.store === 'play' ? m.store_play : m.store_app
		}
	);
	/** Bought on the web through RevenueCat: its billing page manages it. */
	const web = $derived(paid && !!sub && isWebPurchase(sub));
	/** A promotional grant or another store: nothing to manage from here. */
	const elsewhere = $derived(paid && !!sub && !store && !web);
	const cancelled = $derived(paid && !!sub && !sub.willRenew && sub.expiresAt !== null);
	const fmtDate = (t: number) => new Date(t).toLocaleDateString(undefined, { dateStyle: 'long' });

	const planTitle = $derived(
		session.tier === Tier.PRO
			? m.upgrade_pro_name()
			: session.tier === Tier.LITE
				? m.upgrade_lite_name()
				: session.tier === Tier.PLUS
					? m.tier_PLUS()
					: m.tier_FREE()
	);
	const planSub = $derived.by(() => {
		if (!paid)
			return session.tier === Tier.PLUS ? m.account_plan_plus_sub() : m.account_plan_free_sub();
		if (store) return m.account_plan_bought_in({ store: store.name() });
		if (!sub?.expiresAt) return '';
		return cancelled
			? m.account_plan_ends({ date: fmtDate(sub.expiresAt) })
			: m.account_plan_renews({ date: fmtDate(sub.expiresAt) });
	});
	const planHint = $derived(
		!paid
			? m.account_plan_hint_free()
			: !sub
				? '' // Where it was bought isn't known yet, so neither is how to manage it.
				: store
					? m.account_plan_hint_store({ store: store.name() })
					: elsewhere
						? m.account_plan_hint_other()
						: cancelled
							? m.account_plan_hint_cancelled()
							: session.tier === Tier.LITE
								? m.account_plan_hint_lite()
								: m.account_plan_hint_web()
	);
	const syncValue = $derived(
		session.tier === Tier.PRO
			? m.account_sync_on()
			: session.tier === Tier.LITE
				? m.account_sync_library()
				: m.account_sync_off()
	);

	/** A billing or store page; says so if it can't be opened. */
	function openPage(url: string) {
		openExternal(url).catch((err) =>
			toast.show(
				m.common_error({ message: err instanceof Error ? err.message : String(err) }),
				'error'
			)
		);
	}

	/** RevenueCat's billing page: card, receipts, plan changes, cancel and renew. */
	function manageBilling() {
		if (sub?.managementUrl) openPage(sub.managementUrl);
	}

	const tierLabel = $derived(
		session.tier === 'PRO'
			? m.tier_PRO()
			: session.tier === 'LITE'
				? m.tier_LITE()
				: session.tier === 'PLUS'
					? m.tier_PLUS()
					: m.tier_FREE()
	);
</script>

<svelte:head><title>{m.account_title()} · {m.app_name()}</title></svelte:head>

<div class="account">
	{#if !session.account}
		<h2>{m.account_section()}</h2>
		<div class="card group">
			<div class="row">
				<span>{m.account_not_signed_in()}</span>
				<a class="btn primary" href={resolve('/login')}>{m.nav_sign_in()}</a>
			</div>
		</div>
	{:else}
		<h2>{m.account_section()}</h2>
		<div class="card group">
			<div class="row">
				<span>{m.account_signed_in_label()}</span>
				<span class="value">{session.account.email}</span>
			</div>
			<div class="row">
				<span>{m.queue_title()}</span>
				<button type="button" class="btn" onclick={() => (showQueue = true)}
					>{m.queue_open()}</button
				>
			</div>
			<div class="row">
				<span class="stack">
					<span>{m.nav_sign_out()}</span>
					<span class="hint-inline">{m.account_sign_out_hint()}</span>
				</span>
				<button type="button" class="btn" onclick={signOut} disabled={busy}
					>{m.nav_sign_out()}</button
				>
			</div>
		</div>

		<h2>{m.account_plan_section()}</h2>
		<div class="card group">
			<div class="row plan">
				<span class="stack">
					<span class="plan-name"
						>{planTitle}{#if paid}<span class="chip">{tierLabel}</span>{/if}</span
					>
					{#if planSub}<span class="value-left">{planSub}</span>{/if}
				</span>
				<span class="actions">
					{#if !paid}
						<button type="button" class="btn primary" onclick={() => openUpgrade('account')}
							>{m.upgrade_see_plans()}</button
						>
					{:else if store}
						<button type="button" class="btn" onclick={() => openPage(store.url)}
							>{m.account_manage_store({ store: store.name() })}</button
						>
					{:else if web}
						<button type="button" class="btn" class:primary={cancelled} onclick={manageBilling}
							>{cancelled ? m.account_resubscribe() : m.account_manage_billing()}</button
						>
					{/if}
				</span>
			</div>
			<div class="row">
				<span>{m.account_sync_status()}</span>
				<span class="value">{syncValue}</span>
			</div>
			<div class="row">
				<span>{m.account_themes_row()}</span>
				<span class="value"
					>{can.themes(session.tier) ? m.account_themes_all() : m.account_themes_default()}</span
				>
			</div>
		</div>
		<p class="hint">{planHint}</p>

		<h2 bind:this={passkeysHeading}>{m.account_passkeys()}</h2>
		<div class="card group">
			{#each passkeys as p (p.id_passkey)}
				<div class="row">
					<span class="stack">
						<span>{p.device_name}</span>
						<span class="hint-inline"
							>{m.account_added({ date: new Date(p.created_at).toLocaleDateString() })}</span
						>
					</span>
					<button
						type="button"
						class="btn"
						onclick={() => removePasskey(p.id_passkey, p.device_name)}
						disabled={busy}>{m.account_passkey_remove()}</button
					>
				</div>
			{:else}
				<div class="row"><span class="muted">{m.account_no_passkeys()}</span></div>
			{/each}
			<div class="row">
				<span>{m.account_passkey_add()}</span>
				<button
					type="button"
					class="btn primary"
					bind:this={addButton}
					onclick={() => addPasskey()}
					disabled={busy}>{m.account_passkey_add_button()}</button
				>
			</div>
		</div>
		<p class="hint">{m.account_passkeys_hint()}</p>

		<h2>{m.account_danger()}</h2>
		<div class="card group">
			<div class="row">
				<span>{m.account_delete()}</span>
				<button type="button" class="btn danger" onclick={deleteAccount} disabled={busy}
					>{m.account_delete()}</button
				>
			</div>
		</div>
		<p class="hint">{m.account_delete_hint()}</p>
	{/if}
</div>

<SyncQueueSheet bind:open={showQueue} />

<Sheet bind:open={askOpen} title={ask?.title ?? ''}>
	<p>{ask?.message}</p>
	<div class="row-end">
		{#if ask?.action}
			<button type="button" class="btn" onclick={() => (askOpen = false)}
				>{m.common_cancel()}</button
			>
			<button type="button" class="btn danger" onclick={confirmAsk}>{ask.action}</button>
		{:else}
			<button type="button" class="btn primary" onclick={() => (askOpen = false)}
				>{m.common_ok()}</button
			>
		{/if}
	</div>
</Sheet>

<style>
	.row-end {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 16px;
	}
	.account {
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
	.row:first-child {
		border-top: 0;
	}
	.value {
		color: var(--secondary);
		text-align: right;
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
	.plan {
		flex-wrap: wrap;
	}
	.plan-name {
		display: flex;
		align-items: center;
		gap: 10px;
		font: var(--text-h3);
	}
	.value-left {
		color: var(--secondary);
	}
	.chip {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		padding: 2px 8px;
		border-radius: 999px;
		border: 1px solid currentColor;
		color: var(--accent);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.btn.danger {
		background: color-mix(in srgb, var(--error) 14%, transparent);
	}
</style>
