<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import Icon from '$lib/components/Icon.svelte';
	import { toast } from '$lib/components/toast.svelte';
	import { buy, loadTips, type Tip } from '$lib/core/billing/revenuecat';
	import { contributors as loadContributors, type Contributor } from '$lib/core/api/github';
	import { auth } from '$lib/core/auth/service';
	import { ALL_THEMES_UNLOCKED } from '$lib/core/auth/tier';
	import { session } from '$lib/state/session.svelte';
	import { thankForTip } from '$lib/state/tip.svelte';
	import { m } from '$lib/paraglide/messages';

	/** The two maintainers shown above everyone else, as on Android. */
	const FEATURED = ['GianniCarlo', 'Hirobreak'];

	let tips = $state<Tip[] | null>(null);
	/** Why the tips didn't load, so a broken key or an outage isn't shown as "no tips". */
	let loadError = $state<string | null>(null);
	/** Bumped by Try again. */
	let attempt = $state(0);
	let people = $state<Contributor[]>([]);
	/** The tip whose checkout is open. */
	let opening = $state<string | null>(null);

	const appUserId = $derived(
		session.account ? (session.account.revenuecatId ?? session.account.id) : null
	);

	$effect(() => {
		void loadContributors().then((c) => (people = c));
	});
	// Tips are read for whoever is buying: the account, or an anonymous visitor.
	$effect(() => {
		if (!session.ready) return;
		void attempt;
		let stale = false;
		tips = null;
		loadError = null;
		void loadTips(appUserId)
			.then((t) => !stale && (tips = t))
			.catch((err) => {
				if (stale) return;
				console.warn('RevenueCat offerings failed', err);
				loadError = m.common_error({ message: err instanceof Error ? err.message : String(err) });
				tips = [];
			});
		return () => (stale = true);
	});

	const others = $derived(people.filter((p) => !FEATURED.includes(p.login)));

	/** Signed out, the tip goes to an anonymous RevenueCat user and unlocks nothing. */
	async function tip(t: Tip) {
		const account = session.account;
		// A tip must reach the customer the API's webhook knows (see UpgradeDialog).
		if (account && !account.revenuecatId) {
			toast.show(m.billing_no_customer_id(), 'error');
			return;
		}
		opening = t.id;
		try {
			const paid = await buy(
				t.rcPackage,
				account?.revenuecatId ? { appUserId: account.revenuecatId, email: account.email } : null
			);
			if (!paid) return;
			if (account) await auth.refreshTier();
			thankForTip();
		} catch (err) {
			toast.show(
				m.common_error({ message: err instanceof Error ? err.message : String(err) }),
				'error'
			);
		} finally {
			opening = null;
		}
	}
</script>

<svelte:head><title>{m.tip_jar()} · {m.app_name()}</title></svelte:head>

<div class="tips">
	<h2>{m.tip_page_title()}</h2>
	<div class="card group intro">
		<p class="body">{m.tip_body()}</p>
		{#if tips === null}
			<div class="grid" aria-busy="true">
				{#each [0, 1, 2] as i (i)}<div class="tile placeholder"></div>{/each}
			</div>
		{:else if loadError}
			<p class="error" role="alert">{loadError}</p>
			<button type="button" class="btn retry" onclick={() => attempt++}
				>{m.common_try_again()}</button
			>
		{:else if tips.length === 0}
			<p class="muted" role="status">{m.tip_none()}</p>
		{:else}
			<div class="grid">
				{#each tips as t (t.id)}
					<button
						type="button"
						class="tile"
						disabled={opening !== null}
						aria-busy={opening === t.id}
						onclick={() => tip(t)}
					>
						<span class="badge" aria-hidden="true"><Icon name="heart" size={20} /></span>
						<span class="what">
							<span class="name">{t.name}</span>
							<span class="muted small">{m.tip_one_time()}</span>
						</span>
						<span class="pill">
							{#if opening === t.id}
								<span class="spinner" aria-hidden="true"></span>
								<span class="visually-hidden">{m.upgrade_redirecting()}</span>
							{:else}
								{t.price}
							{/if}
						</span>
					</button>
				{/each}
			</div>
		{/if}
		<div class="foot">
			<!-- A signed-out tip isn't linked to an account, so it unlocks nothing: don't promise it. -->
			<span>{ALL_THEMES_UNLOCKED || !session.signedIn ? m.tip_secure() : m.tip_unlocks()}</span>
			{#if !session.signedIn}
				<button
					type="button"
					class="link"
					onclick={() =>
						// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved path plus a query
						goto(`${resolve('/login')}?next=${encodeURIComponent(resolve('/tips'))}`)}
					>{ALL_THEMES_UNLOCKED ? m.tip_signed_out() : m.tip_signed_out_themes()}</button
				>
			{/if}
		</div>
	</div>
	<p class="hint">{m.tip_page_hint()}</p>

	<h2>{m.tip_contributors()}</h2>
	<div class="card group">
		{#each FEATURED as login (login)}
			<a class="row person" href="https://github.com/{login}" target="_blank" rel="noopener">
				<img src="https://github.com/{login}.png?size=72" alt="" width="36" height="36" />
				<span class="login">@{login}</span>
				<span class="muted small">GitHub</span>
			</a>
		{/each}
		{#if others.length}
			<div class="row crowd">
				{#each others as p (p.login)}
					<a href="https://github.com/{p.login}" target="_blank" rel="noopener" title="@{p.login}">
						<img src="{p.avatarUrl}&s=56" alt="@{p.login}" width="28" height="28" loading="lazy" />
					</a>
				{/each}
			</div>
		{/if}
	</div>
</div>

<style>
	.tips {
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
	.intro {
		padding: 24px 32px;
		display: grid;
		gap: 20px;
	}
	.body {
		margin: 0;
		font: var(--text-subheading);
	}
	.muted {
		color: var(--fg-muted);
		margin: 0;
	}
	.small {
		font: var(--text-paragraph-1);
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
		gap: 14px;
	}
	.tile {
		display: grid;
		justify-items: center;
		gap: 12px;
		padding: 20px 16px;
		border-radius: var(--radius);
		border: 1px solid var(--border);
		background: var(--bg-elev);
		color: var(--fg);
		font: inherit;
		text-align: center;
		cursor: pointer;
	}
	.tile:hover:not(:disabled) {
		border-color: var(--accent);
	}
	.tile:disabled {
		cursor: default;
	}
	.tile:disabled:not([aria-busy='true']) {
		opacity: 0.6;
	}
	.tile.placeholder {
		height: 170px;
		background: var(--bg-sunken);
		border-color: transparent;
	}
	.badge {
		width: 40px;
		height: 40px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		background: var(--accent-soft);
		color: var(--accent);
	}
	.what {
		display: grid;
		gap: 2px;
	}
	.name {
		font-weight: 600;
		font-size: 15px;
	}
	.pill {
		min-width: 76px;
		height: 32px;
		padding: 0 16px;
		border-radius: 999px;
		display: grid;
		place-items: center;
		background: var(--accent);
		color: var(--accent-fg);
		font-weight: 600;
	}
	.retry {
		align-self: start;
		justify-self: start;
	}
	.error {
		margin: 0;
		color: var(--danger);
		font: var(--text-paragraph-2);
	}
	.spinner {
		width: 16px;
		height: 16px;
		border-radius: 50%;
		border: 2px solid color-mix(in srgb, var(--accent-fg) 40%, transparent);
		border-top-color: var(--accent-fg);
		animation: spin 0.9s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	.foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 16px;
		padding-top: 16px;
		border-top: 1px solid var(--border);
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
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
	.hint {
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
		margin: 10px 32px 22px;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 18px 0;
		border-top: 1px solid var(--border);
	}
	.row:first-child {
		border-top: 0;
	}
	.person {
		color: var(--fg);
		text-decoration: none;
		font: var(--text-subheading);
	}
	.person:hover .login {
		color: var(--accent);
	}
	.login {
		flex: 1;
	}
	img {
		border-radius: 50%;
		background: var(--bg-sunken);
	}
	.crowd {
		flex-wrap: wrap;
		gap: 6px;
	}
	.crowd a {
		display: block;
		line-height: 0;
	}
	@media (max-width: 600px) {
		/* Rows instead of tall tiles, so all three fit on screen. */
		.tile {
			grid-template-columns: auto 1fr auto;
			align-items: center;
			gap: 14px;
			justify-items: start;
			padding: 14px 16px;
			text-align: left;
		}
		.tile.placeholder {
			height: 72px;
		}
		.group,
		.intro {
			padding-inline: 20px;
		}
		.hint {
			margin-inline: 20px;
		}
	}
</style>
