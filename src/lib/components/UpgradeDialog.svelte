<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import Icon from './Icon.svelte';
	import {
		activeEntitlements,
		buy,
		isWebPurchase,
		storePageOf,
		loadPlans,
		type Entitlement,
		type Plan,
		type PlanCode
	} from '$lib/core/billing/revenuecat';
	import { auth } from '$lib/core/auth/service';
	import { currentPlan } from '$lib/core/auth/tier';
	import { openExternal } from '$lib/core/platform';
	import { toast } from './toast.svelte';
	import { Tier } from '$lib/core/types';
	import { session } from '$lib/state/session.svelte';
	import { upgrade, upgradeHref } from '$lib/state/upgrade.svelte';
	import { m } from '$lib/paraglide/messages';

	type Step = 'plans' | 'signin' | 'checking' | 'paying' | 'owned' | 'slow' | 'welcome' | 'already';

	let dialog = $state<HTMLDialogElement>();
	let step = $state<Step>('plans');
	let plans = $state<Plan[] | null>(null);
	/** Why the plans didn't load, so a broken key or an outage isn't shown as "no plans". */
	let loadError = $state<string | null>(null);
	let period = $state<'month' | 'year'>('year');
	let selected = $state<PlanCode>('pro');
	/** The subscription the account already has, when it blocks a new one. */
	let owned = $state<Entitlement | null>(null);
	let busy = $state(false);
	let error = $state<string | null>(null);
	let note = $state<string | null>(null);
	let inner = $state<HTMLDivElement>();
	/**
	 * The tallest the panel has been at its current width. Steps differ in
	 * length, so the panel keeps this height instead of resizing as you move
	 * through them; a new width (a resized window) measures again.
	 */
	let floor = $state(0);
	/**
	 * Back from checkout the dialog reopens as a new screen with nothing to
	 * keep steady, so it fits its content instead of the plans step's height.
	 */
	let compact = $state(false);
	/**
	 * What had focus when the dialog opened. The dialog would hand focus back to
	 * it on close, but reopening after checkout replaces it with <body>.
	 */
	let opener: HTMLElement | null = null;
	/** The step last shown, to tell a step change from the dialog opening. */
	let shownStep: Step | null = null;

	// A new step destroys the button that led to it, dropping focus to <body>
	// where screen readers say nothing: move it to the new step's heading.
	$effect(() => {
		const now = step;
		untrack(() => {
			const before = shownStep;
			shownStep = now;
			if (!before || before === now || now === 'paying' || !dialog?.open) return;
			void tick().then(() => {
				const h = dialog?.querySelector<HTMLElement>('h2');
				if (!h || !dialog?.open) return;
				h.tabIndex = -1;
				h.focus({ preventScroll: true });
			});
		});
	});

	$effect(() => {
		const el = inner;
		if (!el) return;
		let width = 0;
		const ro = new ResizeObserver(() => {
			if (!el.offsetWidth) return;
			if (el.offsetWidth !== width) {
				if (width) {
					floor = 0;
					width = el.offsetWidth;
					return;
				}
				width = el.offsetWidth;
			}
			if (el.offsetHeight > floor) floor = el.offsetHeight;
		});
		ro.observe(el);
		return () => ro.disconnect();
	});

	const uid = $props.id();
	const titleId = `upgrade-title-${uid}`;

	const NAMES: Record<PlanCode, () => string> = {
		pro: m.upgrade_pro_name,
		lite: m.upgrade_lite_name
	};
	const SUMMARIES: Record<PlanCode, () => string> = {
		pro: m.upgrade_pro_summary,
		lite: m.upgrade_lite_summary
	};
	const FEATURES: Record<PlanCode, (() => string)[]> = {
		pro: [m.upgrade_pro_f1, m.upgrade_pro_f2, m.upgrade_pro_f3],
		lite: [m.upgrade_lite_f1, m.upgrade_lite_f2, m.upgrade_lite_f3]
	};
	const REASONS = {
		account: m.upgrade_reason_account,
		themes: m.upgrade_reason_themes,
		stream: m.upgrade_reason_stream,
		cloud: m.upgrade_reason_cloud
	};
	const isLite = $derived(session.tier === Tier.LITE);
	const periods = $derived([...new Set((plans ?? []).map((p) => p.interval))]);
	function planFor(code: PlanCode): Plan | undefined {
		return (
			plans?.find((p) => p.code === code && p.interval === period) ??
			plans?.find((p) => p.code === code)
		);
	}
	const options = $derived((['pro', 'lite'] as PlanCode[]).filter((c) => planFor(c)));
	/** Options the person can pick: not the Lite plan they already have. */
	const pickable = $derived(options.filter((c) => !(c === 'lite' && isLite)));
	/** The one option in the tab order, as in a native radio group. */
	const tabStop = $derived(pickable.includes(selected) ? selected : pickable[0]);
	const optionEls: Partial<Record<PlanCode, HTMLButtonElement>> = $state({});

	/** Arrow keys move the selection through the options, as native radios do. */
	function onOptionKey(e: KeyboardEvent) {
		const i = pickable.indexOf(selected);
		const n = pickable.length;
		const next =
			e.key === 'ArrowDown' || e.key === 'ArrowRight'
				? pickable[(i + 1) % n]
				: e.key === 'ArrowUp' || e.key === 'ArrowLeft'
					? pickable[(i - 1 + n) % n]
					: e.key === 'Home'
						? pickable[0]
						: e.key === 'End'
							? pickable[n - 1]
							: null;
		if (!next) return;
		e.preventDefault();
		selected = next;
		optionEls[next]?.focus();
	}
	const chosen = $derived(planFor(selected));
	/** Signed out: plan, account, payment. Signed in: plan, payment. */
	const total = $derived(session.signedIn ? 2 : 3);
	const stepNumber = $derived(step === 'plans' ? 1 : step === 'signin' ? 2 : null);

	function satisfied(code: PlanCode): boolean {
		return session.tier === Tier.PRO || (code === 'lite' && session.tier === Tier.LITE);
	}

	function errorText(err: unknown): string {
		return m.common_error({ message: err instanceof Error ? err.message : String(err) });
	}

	/** A billing or store page; says so if it can't be opened. */
	function openPage(url: string) {
		openExternal(url).catch((err) => toast.show(errorText(err), 'error'));
	}

	const appUserId = () =>
		session.account ? (session.account.revenuecatId ?? session.account.id) : null;

	async function fetchPlans() {
		// Keep a loaded catalog, but ask again after a failed or empty load.
		if (!plans?.length) {
			plans = null;
			loadError = null;
			try {
				plans = await loadPlans(appUserId());
				if (!plans.some((p) => p.interval === period) && plans[0]) period = plans[0].interval;
			} catch (err) {
				console.warn('RevenueCat offerings failed', err);
				loadError = errorText(err);
				plans = [];
			}
		}
		// The plan asked for may not be on sale: start on one that is.
		if (!pickable.includes(selected) && pickable[0]) selected = pickable[0];
	}

	$effect(() => {
		if (!dialog) return;
		const open = upgrade.open;
		// Only opening and closing reset the dialog, not a tier change while it is up.
		untrack(() => {
			if (open && !dialog!.open && step !== 'paying') {
				error = null;
				note = null;
				owned = null;
				compact = false;
				busy = false;
				selected = isLite ? 'pro' : upgrade.plan;
				step = 'plans';
				shownStep = 'plans';
				opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
				dialog!.showModal();
				void fetchPlans();
			} else if (!open && dialog!.open) dialog!.close();
		});
	});

	// Back from the billing page or the store with the plan changed: say so.
	$effect(() => {
		if (step === 'owned' && satisfied(selected)) step = 'already';
	});

	function close() {
		upgrade.open = false;
	}

	function next() {
		error = null;
		if (!session.signedIn) step = 'signin';
		else void checkout();
	}

	async function signIn() {
		const back = upgradeHref(page.url.pathname, upgrade.from, selected);
		close();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved path plus a query
		await goto(`${resolve('/login')}?next=${encodeURIComponent(back)}`);
	}

	/**
	 * One subscription per account: read what the account has, from any store,
	 * before offering a new one. A plan change goes to where it was bought.
	 */
	async function checkout() {
		const account = session.account;
		const id = appUserId();
		if (!chosen || !account || !id) return;
		busy = true;
		error = null;
		try {
			const plan = currentPlan(
				(await activeEntitlements(id)).filter((e) => e.id === 'pro' || e.id === 'lite')
			);
			if (plan) {
				await auth.refreshTier();
				if (satisfied(selected)) step = 'already';
				else {
					owned = plan;
					step = 'owned';
				}
				return;
			}
			// Reads can fall back to the account id, but a purchase must reach the
			// customer the API's webhook knows: an account without one can't buy.
			const buyerId = account.revenuecatId;
			if (!buyerId) {
				error = m.billing_no_customer_id();
				return;
			}
			// RevenueCat's checkout opens over the page; a modal dialog would leave it inert.
			step = 'paying';
			dialog?.close();
			const result = await buy(chosen.rcPackage, { appUserId: buyerId, email: account.email });
			reopen();
			if (result) await confirmPurchase();
			else step = 'plans';
		} catch (err) {
			if (step === 'paying') {
				step = 'plans';
				reopen();
			}
			error = errorText(err);
		} finally {
			busy = false;
		}
	}

	/**
	 * Back from RevenueCat's checkout. showModal would focus the close button,
	 * and after typing a card it would show a focus ring: focus the panel instead.
	 */
	function reopen() {
		if (!upgrade.open || !dialog || dialog.open) return;
		dialog.showModal();
		inner?.focus({ preventScroll: true });
	}

	/** RevenueCat grants the entitlement with the purchase, so one read is enough. */
	async function confirmPurchase() {
		compact = true;
		step = 'checking';
		await auth.refreshTier();
		step = satisfied(selected) ? 'welcome' : 'slow';
	}

	async function refreshStatus() {
		busy = true;
		note = null;
		try {
			await auth.refreshTier();
			if (satisfied(selected)) step = 'already';
			else note = m.upgrade_none_found();
		} finally {
			busy = false;
		}
	}

	const reason = $derived(REASONS[upgrade.from]());
	const ownedName = $derived(
		session.tier === Tier.PRO ? m.upgrade_pro_name() : m.upgrade_lite_name()
	);
	const ownedStore = $derived(owned ? storePageOf(owned) : null);
	const ownedStoreName = $derived(ownedStore?.store === 'play' ? m.store_play() : m.store_app());
	const ownedWeb = $derived(!!owned && isWebPurchase(owned));
</script>

<dialog
	bind:this={dialog}
	class="upgrade"
	aria-labelledby={titleId}
	onclose={() => {
		if (dialog?.open || step === 'paying') return;
		close();
		if (opener?.isConnected) opener.focus();
		opener = null;
	}}
	onclick={(e) => {
		if (e.target === dialog) close();
	}}
>
	<div
		class="inner"
		class:compact
		tabindex="-1"
		bind:this={inner}
		style:min-height={floor && !compact ? `${floor}px` : null}
	>
		<div class="top">
			{#if step === 'signin' || step === 'owned'}
				<button
					type="button"
					class="btn icon"
					aria-label={m.upgrade_back()}
					onclick={() => {
						error = null;
						step = 'plans';
					}}><Icon name="back" size={20} /></button
				>
			{/if}
			<span class="step">
				{#if stepNumber}{m.upgrade_step({ n: stepNumber, total })}{/if}
			</span>
			<button type="button" class="btn icon" aria-label={m.common_close()} onclick={close}
				><Icon name="close" size={20} /></button
			>
		</div>

		{#if step === 'plans'}
			<div class="head">
				<h2 id={titleId}>
					{upgrade.from === 'stream' ? m.upgrade_title_stream() : m.upgrade_title()}
				</h2>
				<p class="muted">{reason}</p>
			</div>
			{#if plans === null}
				<div class="center" role="status">
					<span class="spinner" aria-hidden="true"></span>
					<span class="visually-hidden">{m.common_loading()}</span>
				</div>
			{:else if options.length === 0}
				{#if loadError}
					<p class="error" role="alert">{loadError}</p>
					<button type="button" class="btn wide" onclick={fetchPlans}>{m.common_try_again()}</button
					>
				{:else}
					<p class="muted" role="status">{m.upgrade_no_plans()}</p>
				{/if}
			{:else}
				{#if periods.length > 1}
					<div class="seg" role="group" aria-label={m.upgrade_period()}>
						<button
							type="button"
							aria-pressed={period === 'month'}
							onclick={() => (period = 'month')}>{m.upgrade_monthly()}</button
						>
						<button type="button" aria-pressed={period === 'year'} onclick={() => (period = 'year')}
							>{m.upgrade_yearly()}</button
						>
					</div>
				{/if}
				<div class="options" role="radiogroup" aria-labelledby={titleId}>
					{#each options as code (code)}
						{@const plan = planFor(code)!}
						{@const current = code === 'lite' && isLite}
						<button
							type="button"
							role="radio"
							class="option"
							aria-checked={selected === code}
							tabindex={code === tabStop ? 0 : -1}
							disabled={current}
							bind:this={optionEls[code]}
							onclick={() => (selected = code)}
							onkeydown={onOptionKey}
						>
							<span class="radio" aria-hidden="true"></span>
							<span class="what">
								<span class="name">{NAMES[code]()}</span>
								<span class="muted small">{current ? m.upgrade_current() : SUMMARIES[code]()}</span>
							</span>
							<span class="price">
								<span class="amount">{plan.price}</span>
								<span class="muted tiny"
									>{plan.interval === 'year' ? m.upgrade_per_year() : m.upgrade_per_month()}</span
								>
							</span>
						</button>
					{/each}
				</div>
				<!-- Every option's list sits in one cell, so the longest sets the height. -->
				<div class="features-stack">
					{#each options as code (code)}
						<ul class="features" class:shown={code === selected}>
							{#each FEATURES[code] as feature, i (i)}
								<li><Icon name="check" size={16} />{feature()}</li>
							{/each}
						</ul>
					{/each}
				</div>
				{#if error}<p class="error" role="alert">{error}</p>{/if}
				<button type="button" class="btn primary wide" disabled={busy || !chosen} onclick={next}
					>{m.upgrade_continue()}</button
				>
				{#if upgrade.from === 'themes'}
					<p class="foot muted">
						{m.upgrade_themes_tip_prefix()}
						<button
							type="button"
							class="link"
							onclick={() => {
								close();
								void goto(resolve('/tips'));
							}}>{m.upgrade_themes_tip()}</button
						>
					</p>
				{:else if session.signedIn}
					<p class="foot muted">
						{m.upgrade_refresh_prefix()}
						<button type="button" class="link" disabled={busy} onclick={refreshStatus}
							>{m.upgrade_refresh()}</button
						>
					</p>
					{#if note}<p class="foot muted" role="status">{note}</p>{/if}
				{/if}
			{/if}
		{:else if step === 'signin'}
			<div class="head">
				<h2 id={titleId}>{m.upgrade_signin_title()}</h2>
				<p class="muted">{m.upgrade_signin_body({ plan: NAMES[selected]() })}</p>
			</div>
			{#if chosen}
				<div class="summary">
					<span class="what">
						<span class="name">{NAMES[selected]()}</span>
						<span class="muted tiny">{SUMMARIES[selected]()}</span>
					</span>
					<span class="due">
						<span class="amount">{chosen.price}</span>
						<span class="muted tiny"
							>{chosen.interval === 'year' ? m.upgrade_per_year() : m.upgrade_per_month()}</span
						>
					</span>
				</div>
			{/if}
			<button type="button" class="btn primary wide" onclick={signIn}>{m.nav_sign_in()}</button>
		{:else if step === 'owned' && owned}
			<div class="head">
				<h2 id={titleId}>{m.upgrade_already({ plan: ownedName })}</h2>
				<p class="muted">
					{ownedWeb
						? m.upgrade_owned_web({ plan: NAMES[selected]() })
						: ownedStore
							? m.account_plan_hint_store({ store: ownedStoreName })
							: m.upgrade_store_owned()}
				</p>
			</div>
			{#if ownedWeb}
				<button
					type="button"
					class="btn primary wide"
					onclick={() => owned?.managementUrl && openPage(owned.managementUrl)}
					>{m.account_manage_billing()}</button
				>
			{:else if ownedStore}
				<button
					type="button"
					class="btn primary wide"
					onclick={() => ownedStore && openPage(ownedStore.url)}
					>{m.account_manage_store({ store: ownedStoreName })}</button
				>
			{:else}
				<button type="button" class="btn primary wide" onclick={close}>{m.common_ok()}</button>
			{/if}
		{:else if step === 'checking' || step === 'paying'}
			<div class="center" role="status">
				<span class="spinner" aria-hidden="true"></span>
				<span id={titleId} class="muted">{m.upgrade_checking()}</span>
			</div>
		{:else if step === 'slow'}
			<div class="head">
				<h2 id={titleId}>{m.upgrade_checking()}</h2>
				<p class="muted">{m.upgrade_slow()}</p>
			</div>
			<button type="button" class="btn primary wide" onclick={confirmPurchase}
				>{m.upgrade_check_again()}</button
			>
		{:else}
			<div class="done">
				<span class="badge" aria-hidden="true"><Icon name="check" size={28} /></span>
				<h2 id={titleId}>
					{step === 'welcome'
						? m.upgrade_welcome({ plan: NAMES[selected]() })
						: m.upgrade_already({ plan: ownedName })}
				</h2>
				<p class="muted">
					{step === 'already'
						? m.upgrade_already_body()
						: selected === 'pro'
							? m.upgrade_welcome_pro()
							: m.upgrade_welcome_lite()}
				</p>
			</div>
			<button type="button" class="btn primary wide" onclick={close}>{m.common_ok()}</button>
		{/if}
	</div>
</dialog>

<style>
	.upgrade {
		border: 0;
		padding: 0;
		background: transparent;
		width: 100%;
		max-width: min(440px, calc(100vw - 32px));
		max-height: calc(100vh - 32px);
	}
	.upgrade::backdrop {
		background: var(--backdrop);
		backdrop-filter: blur(2px);
	}
	.inner {
		background: var(--bg-sheet);
		color: var(--fg);
		border-radius: 16px;
		border: 1px solid var(--sheet-edge);
		box-shadow: var(--shadow);
		padding: 14px 24px 24px;
		display: flex;
		flex-direction: column;
		gap: 16px;
		/* About the plans step, so the first open does not grow once they load. */
		min-height: min(450px, calc(100vh - 32px));
		max-height: calc(100vh - 32px);
		overflow-y: auto;
	}
	.inner.compact {
		min-height: 0;
	}
	.inner.compact > .wide {
		margin-top: 8px;
	}
	/* Short steps keep the title at the top and their action at the bottom. */
	.inner > .wide {
		margin-top: auto;
	}
	.top {
		display: flex;
		align-items: center;
		gap: 4px;
		margin: 0 -12px 0 -12px;
		min-height: 40px;
	}
	.step {
		flex: 1;
		padding-left: 12px;
		font: var(--text-paragraph-1);
		font-weight: 500;
		color: var(--fg-muted);
	}
	.top .btn.icon + .step {
		padding-left: 0;
	}
	.head {
		display: grid;
		gap: 4px;
	}
	/* Focused from script when the step changes, to be read out; not a control. */
	h2:focus {
		outline: none;
	}
	h2 {
		font: var(--text-h3);
		font-size: 20px;
		letter-spacing: var(--tracking-tight);
	}
	.muted {
		color: var(--fg-muted);
		margin: 0;
	}
	.small {
		font-size: 13px;
	}
	.tiny {
		font: var(--text-paragraph-1);
	}
	.seg {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		padding: 3px;
		border-radius: 999px;
		background: var(--bg-sunken);
	}
	.seg button {
		height: 32px;
		border: 0;
		border-radius: 999px;
		background: transparent;
		color: var(--fg-muted);
		font: inherit;
		font-weight: 600;
		font-size: 13px;
	}
	.seg button[aria-pressed='true'] {
		background: var(--bg-elev);
		color: var(--fg);
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
	}
	.options {
		display: grid;
		gap: 8px;
	}
	.option {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 12px 14px;
		border-radius: 12px;
		border: 1px solid var(--border);
		background: var(--bg-elev);
		color: var(--fg);
		font: inherit;
		text-align: left;
	}
	.option:hover:not(:disabled) {
		border-color: var(--secondary);
	}
	/* Whole-pixel lines only: a fractional border or a soft halo looks ragged
	   on 1x screens. The inset ring doubles the border without moving content. */
	.option[aria-checked='true'] {
		border-color: var(--accent);
		box-shadow: inset 0 0 0 1px var(--accent);
	}
	.option:disabled {
		opacity: 0.6;
	}
	.radio {
		flex: none;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		border: 2px solid var(--secondary);
	}
	.option[aria-checked='true'] .radio {
		border: 5px solid var(--accent);
	}
	.what {
		flex: 1;
		min-width: 0;
		display: grid;
		gap: 1px;
	}
	.name {
		font-weight: 600;
	}
	.price,
	.due {
		display: grid;
		justify-items: end;
	}
	.amount {
		font-weight: 600;
	}
	.features {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 8px;
		font-size: 13px;
	}
	.features li {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.features-stack {
		display: grid;
	}
	.features-stack > .features {
		grid-area: 1 / 1;
		visibility: hidden;
	}
	.features-stack > .features.shown {
		visibility: visible;
	}
	.features :global(svg) {
		flex: none;
		color: var(--accent);
	}
	.summary {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 12px 14px;
		border-radius: 12px;
		background: var(--bg-sunken);
	}
	.wide {
		width: 100%;
		min-height: 44px;
		font-weight: 600;
	}
	.foot {
		text-align: center;
		font: var(--text-paragraph-1);
	}
	.link {
		border: 0;
		padding: 0;
		background: none;
		color: var(--accent);
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}
	.link:hover {
		text-decoration: underline;
	}
	.error {
		margin: 0;
		color: var(--danger);
		font: var(--text-paragraph-2);
	}
	.center {
		margin-block: auto;
		display: grid;
		justify-items: center;
		gap: 14px;
		padding: 28px 0 20px;
		text-align: center;
	}
	.spinner {
		width: 30px;
		height: 30px;
		border-radius: 50%;
		border: 3px solid var(--border);
		border-top-color: var(--accent);
		animation: spin 0.9s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.spinner {
			animation-duration: 2.4s;
		}
	}
	/* Centred in the space above the button, which stays at the bottom like every other step's. */
	.done {
		flex: 1;
		display: grid;
		align-content: center;
		justify-items: center;
		gap: 10px;
		text-align: center;
	}
	.badge {
		width: 56px;
		height: 56px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		background: var(--accent-soft);
		color: var(--accent);
	}
	/* Focused on reopening after checkout, so no control shows a ring the person didn't ask for. */
	.inner:focus-visible {
		box-shadow: var(--shadow);
		border-radius: 16px;
	}
</style>
