<script lang="ts">
	import { tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { asset, resolve } from '$app/paths';
	import { auth } from '$lib/core/auth/service';
	import { passkeysSupported } from '$lib/core/auth/webauthn';
	import { googleConfigured, renderGoogleButton } from '$lib/core/auth/google';
	import {
		appleConfigured,
		signInWithApplePopup,
		AppleSignInCancelled
	} from '$lib/core/auth/apple';
	import { ApiError } from '$lib/core/api/client';
	import { isTauri } from '$lib/core/platform';
	import { buildHandoffUrl } from '$lib/core/auth/handoff';
	import { browserSignInConfigured, startBrowserSignIn } from '$lib/core/auth/desktop';
	import { loadAccount, loadToken } from '$lib/core/auth/session';
	import { session } from '$lib/state/session.svelte';
	import { m } from '$lib/paraglide/messages';
	import AppIcon from '$lib/components/AppIcon.svelte';
	import Icon from '$lib/components/Icon.svelte';

	let email = $state('');
	let code = $state('');
	/** Signing in with an existing passkey, or creating an account (email, then code). */
	let mode = $state<'signin' | 'create'>('signin');
	let step = $state<'email' | 'code'>('email');
	let busy = $state(false);
	let error = $state<string | null>(null);
	let googleEl = $state<HTMLDivElement>();
	let newEmailInput = $state<HTMLInputElement>();
	let codeInput = $state<HTMLInputElement>();

	/** Inside the desktop app: sign in through the system browser instead. */
	const desktopApp = isTauri();
	/** In the browser, opened by the desktop app: hand the session back to it. */
	const handoffState = $derived(
		!desktopApp && page.url.searchParams.get('desktop') === '1'
			? page.url.searchParams.get('state')
			: null
	);
	let waiting = $state(false);
	let handoffLink = $state<string | null>(null);

	/** Where to go after signing in: a same-origin path only (the upgrade dialog sends one). */
	const nextPath = $derived.by(() => {
		const n = page.url.searchParams.get('next');
		if (!n?.startsWith('/')) return null;
		// Resolve it rather than pattern-match: browsers read `/\evil.com` as `//evil.com`.
		let u: URL;
		try {
			u = new URL(n, page.url.origin);
		} catch {
			return null; // `//[` and other invalid hosts
		}
		return u.origin === page.url.origin ? u.pathname + u.search + u.hash : null;
	});

	$effect(() => {
		if (session.signedIn && !handoffState)
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- nextPath is a same-origin path
			void goto(nextPath ?? resolve('/library'), { replaceState: true });
	});

	/** Send the signed-in session to the desktop app that opened this page. */
	async function handOff() {
		const [account, token] = await Promise.all([loadAccount(), loadToken()]);
		if (!account || !token || !handoffState) return;
		handoffLink = buildHandoffUrl(account, token, handoffState);
		window.location.href = handoffLink;
	}

	async function afterSignIn() {
		if (handoffState) await handOff();
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- nextPath is a same-origin path
		else await goto(nextPath ?? resolve('/library'), { replaceState: true });
	}

	async function openBrowser() {
		error = null;
		try {
			await startBrowserSignIn(nextPath);
			waiting = true;
		} catch (err) {
			error = m.login_error({ message: err instanceof Error ? err.message : String(err) });
		}
	}

	// The colour scheme the layout applied, so the Google button can follow it.
	let scheme = $state<'light' | 'dark'>('light');
	$effect(() => {
		const root = document.documentElement;
		const read = () => (scheme = root.dataset.scheme === 'dark' ? 'dark' : 'light');
		read();
		const observer = new MutationObserver(read);
		observer.observe(root, { attributes: true, attributeFilter: ['data-scheme'] });
		return () => observer.disconnect();
	});

	$effect(() => {
		if (googleEl && googleConfigured) {
			renderGoogleButton(
				googleEl,
				async (token) => {
					busy = true;
					try {
						await auth.signInWithGoogle(token);
						await afterSignIn();
					} catch (err) {
						error = m.login_error({ message: err instanceof Error ? err.message : String(err) });
					} finally {
						busy = false;
					}
				},
				scheme
			).catch((err) => (error = String(err)));
		}
	});

	async function signInApple() {
		busy = true;
		error = null;
		try {
			const { idToken } = await signInWithApplePopup();
			await auth.signInWithApple(idToken);
			await afterSignIn();
		} catch (err) {
			// Closing Apple's popup is a cancel, not a failure: no message.
			if (err instanceof AppleSignInCancelled) return;
			error = m.login_error({ message: err instanceof Error ? err.message : String(err) });
		} finally {
			busy = false;
		}
	}

	async function signIn() {
		busy = true;
		error = null;
		try {
			await auth.signInWithPasskey(email.trim());
			await afterSignIn();
		} catch (err) {
			error = m.login_error({ message: err instanceof Error ? err.message : String(err) });
		} finally {
			busy = false;
		}
	}

	function switchMode(next: 'signin' | 'create') {
		mode = next;
		step = 'email';
		code = '';
		error = null;
		if (next === 'create') void tick().then(() => newEmailInput?.focus());
	}

	/** The step's form is replaced, so move focus into the new one. */
	async function showStep(next: 'email' | 'code') {
		step = next;
		await tick();
		(next === 'code' ? codeInput : newEmailInput)?.focus();
	}

	async function startRegister() {
		busy = true;
		error = null;
		try {
			await auth.sendCode(email.trim());
			code = '';
			await showStep('code');
		} catch (err) {
			if (err instanceof ApiError && err.code === 'EMAIL_ALREADY_REGISTERED') {
				switchMode('signin');
				error = m.login_email_registered();
			} else error = m.login_error({ message: err instanceof Error ? err.message : String(err) });
		} finally {
			busy = false;
		}
	}

	async function verify() {
		busy = true;
		error = null;
		try {
			const token = await auth.checkCode(email.trim(), code.trim());
			await auth.registerWithPasskey(email.trim(), token);
			await afterSignIn();
		} catch (err) {
			if (err instanceof ApiError && err.status === 409) {
				switchMode('signin');
				error = m.login_email_registered();
			} else error = m.login_error({ message: err instanceof Error ? err.message : String(err) });
		} finally {
			busy = false;
		}
	}

	// Seconds for one full loop of each column's belt: slow, and never in step.
	const BELT_SECONDS = [90, 110, 100, 120];

	// The collage on the right: first editions of classics in the public domain,
	// from Wikimedia Commons (design/login-covers.md lists each source).
	const columns = [
		[
			'pride-and-prejudice',
			'anne-of-green-gables',
			'return-of-sherlock-holmes',
			'little-women',
			'dracula'
		],
		[
			'war-and-peace',
			'hound-of-the-baskervilles',
			'call-of-the-wild',
			'frankenstein',
			'secret-garden'
		],
		[
			'jekyll-and-hyde',
			'alice-in-wonderland',
			'jungle-book',
			'wuthering-heights',
			'christmas-carol'
		],
		[
			'time-machine',
			'great-gatsby',
			'wizard-of-oz',
			'war-of-the-worlds',
			'mysterious-affair-at-styles'
		]
	];
	const tints = [
		'#3a4f7a',
		'#6b3a2c',
		'#2f5d50',
		'#5a3e7a',
		'#8a6d2f',
		'#2c4a6b',
		'#7a3a4f',
		'#4a4a4a',
		'#2e6b7a',
		'#6b5a2c'
	];
</script>

{#snippet createSteps()}
	<!-- Both steps have the same rows (intro, field, button, note, one link) and
	     share one cell, so the card keeps a single height and nothing moves. -->
	<div class="steps">
		<form
			class="form"
			class:current={step === 'email'}
			inert={step !== 'email'}
			onsubmit={(e) => {
				e.preventDefault();
				void startRegister();
			}}
		>
			<p class="muted">{m.login_create_hint()}</p>
			<label class="visually-hidden" for="new-email">{m.login_email()}</label>
			<input
				id="new-email"
				bind:this={newEmailInput}
				type="email"
				autocomplete="email"
				placeholder={m.login_email()}
				bind:value={email}
				required
			/>
			<button type="submit" class="cta" disabled={busy || !email}>{m.login_send_code()}</button>
			<div class="step-foot">
				<p class="muted small">{m.login_create_no_password()}</p>
				<p class="foot-action muted">
					{m.login_have_account()}
					<button type="button" class="link" onclick={() => switchMode('signin')}
						>{m.login_sign_in_instead()}</button
					>
				</p>
			</div>
		</form>
		<form
			class="form"
			class:current={step === 'code'}
			inert={step !== 'code'}
			onsubmit={(e) => {
				e.preventDefault();
				void verify();
			}}
		>
			<p class="muted">{m.login_code_sent({ email })}</p>
			<label class="visually-hidden" for="code">{m.login_code()}</label>
			<input
				id="code"
				bind:this={codeInput}
				inputmode="numeric"
				pattern={'[0-9]{6}'}
				maxlength="6"
				autocomplete="one-time-code"
				placeholder={m.login_code()}
				bind:value={code}
				required
			/>
			<button type="submit" class="cta" disabled={busy || code.length < 6}>
				<svg
					width="18"
					height="18"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
					><path d="M7 11V7a5 5 0 0 1 10 0v4" /><rect
						x="4"
						y="11"
						width="16"
						height="10"
						rx="2"
					/></svg
				>
				{m.login_verify_create()}
			</button>
			<div class="step-foot">
				<p class="muted small">{m.login_create_passkey_hint()}</p>
				<p class="foot-action">
					<button type="button" class="link" onclick={() => showStep('email')} disabled={busy}
						>{m.login_change_email()}</button
					>
				</p>
			</div>
		</form>
	</div>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
{/snippet}

{#snippet signInMethods()}
	<!-- Apple and Google first: one tap for most people. Passkeys below. -->
	{#if appleConfigured || googleConfigured}
		<div class="social">
			{#if appleConfigured}
				<button type="button" class="cta apple" onclick={signInApple} disabled={busy}>
					<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"
						><path
							d="M16.4 12.6c0-2.4 2-3.6 2.1-3.7-1.1-1.7-2.9-1.9-3.5-1.9-1.5-.2-2.9.9-3.7.9-.8 0-1.9-.9-3.2-.8-1.6 0-3.1 1-4 2.4-1.7 3-.4 7.3 1.2 9.7.8 1.2 1.8 2.5 3 2.4 1.2 0 1.7-.8 3.2-.8s1.9.8 3.2.8c1.3 0 2.2-1.2 3-2.4.9-1.3 1.3-2.6 1.3-2.7 0 0-2.6-1-2.6-3.9zM14 5.4c.7-.8 1.1-1.9 1-3-1 0-2.1.7-2.8 1.5-.6.7-1.2 1.8-1 2.9 1 .1 2.1-.6 2.8-1.4z"
						/></svg
					>
					{m.login_apple()}
				</button>
			{/if}
			{#if googleConfigured}
				<div bind:this={googleEl} class="google"></div>
			{/if}
		</div>
		<div class="or muted">{m.login_or()}</div>
	{/if}

	{#if !passkeysSupported()}
		<p role="alert">{m.login_passkeys_unsupported()}</p>
		<!-- Each branch shows the error where its own form is; here it is Apple's or Google's. -->
		{#if error}<p class="error" role="alert">{error}</p>{/if}
	{:else if mode === 'signin'}
		<form
			class="form"
			onsubmit={(e) => {
				e.preventDefault();
				void signIn();
			}}
		>
			<label class="visually-hidden" for="email">{m.login_email()}</label>
			<input
				id="email"
				type="email"
				autocomplete="username webauthn"
				placeholder={m.login_email()}
				bind:value={email}
				required
			/>
			<button type="submit" class="cta" disabled={busy || !email}>
				<svg
					width="18"
					height="18"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
					><path d="M7 11V7a5 5 0 0 1 10 0v4" /><rect
						x="4"
						y="11"
						width="16"
						height="10"
						rx="2"
					/></svg
				>
				{m.login_continue_passkey()}
			</button>
		</form>
		{#if error}<p class="error" role="alert">{error}</p>{/if}
		<p class="switch muted">
			{m.login_new_here()}
			<button type="button" class="link" onclick={() => switchMode('create')}
				>{m.login_create_account()}</button
			>
		</p>
	{:else}
		<!-- Creating an account: its own heading and steps, so it never reads as
		     part of signing in. -->
		<div class="create">
			<div class="create-head">
				<h2>{m.login_create_title()}</h2>
				<span class="muted">{m.login_step({ n: step === 'email' ? 1 : 2, total: 2 })}</span>
			</div>
			{@render createSteps()}
		</div>
	{/if}
{/snippet}

<svelte:head><title>{m.nav_sign_in()} · {m.app_name()}</title></svelte:head>

<div class="login">
	{#if handoffState}
		<!-- Opened by the desktop app: a minimal, centered page like a device sign-in. -->
		<div class="device">
			<AppIcon size={72} shadow />
			<h1>{m.handoff_title()}</h1>
			<div class="device-card">
				{#if handoffLink}
					<span class="done-mark" aria-hidden="true"><Icon name="check" size={22} /></span>
					<p><strong>{m.handoff_returning()}</strong></p>
					<p class="muted">{m.handoff_returning_hint()}</p>
					<button
						type="button"
						class="cta"
						onclick={() => {
							if (handoffLink) window.location.href = handoffLink;
						}}>{m.handoff_return()}</button
					>
				{:else if session.signedIn}
					<div class="who">
						<span class="avatar" aria-hidden="true"
							>{(session.account?.email ?? '?').slice(0, 1).toUpperCase()}</span
						>
						<span class="who-text">
							<span class="muted">{m.handoff_signed_in_label()}</span>
							<strong>{session.account?.email ?? ''}</strong>
						</span>
					</div>
					<button type="button" class="cta" onclick={handOff}>{m.handoff_continue()}</button>
					<button type="button" class="link" onclick={() => auth.logout()}
						>{m.handoff_other_account()}</button
					>
				{:else}
					{@render signInMethods()}
				{/if}
			</div>
			<p class="device-note muted">{m.handoff_note()}</p>
		</div>
	{:else if mode === 'create' && !desktopApp}
		<!-- Creating an account: the plain page of the desktop hand-off, held at
		     the top rather than centered, so moving between steps never shifts it. -->
		<div class="device create-page">
			<AppIcon size={72} shadow />
			<div class="create-title">
				<h1>{m.login_create_title()}</h1>
				<span class="muted">{m.login_step({ n: step === 'email' ? 1 : 2, total: 2 })}</span>
			</div>
			<div class="device-card">
				{@render createSteps()}
			</div>
		</div>
	{:else}
		<div class="split">
			<section class="left">
				<div class="content">
					<div class="logo"><AppIcon size={120} shadow /></div>
					<h1>{m.login_welcome()}</h1>
					<p class="muted">{m.login_subtitle()}</p>

					{#if desktopApp}
						<div class="handoff">
							{#if !browserSignInConfigured}
								<p role="alert">{m.desktop_not_configured()}</p>
							{:else if waiting}
								<p><strong>{m.desktop_waiting()}</strong></p>
								<p class="muted">{m.desktop_waiting_hint()}</p>
								<button type="button" class="link" onclick={openBrowser}
									>{m.desktop_try_again()}</button
								>
							{:else}
								<button type="button" class="cta" onclick={openBrowser}
									>{m.desktop_sign_in()}</button
								>
								<p class="muted">{m.desktop_sign_in_hint()}</p>
							{/if}
							{#if error}<p class="error" role="alert">{error}</p>{/if}
						</div>
					{:else}
						{@render signInMethods()}
					{/if}

					<a class="local" href={resolve('/library')}>{m.login_local_only()}</a>
				</div>
				<footer class="foot muted">
					{m.login_footer_open_source()}
					<a href="https://discord.gg/MjCUXgU" target="_blank" rel="noreferrer"
						>{m.login_footer_discord()}</a
					>
					{m.login_footer_or()}
					<a href="https://github.com/tortugapower/bookplayerweb" target="_blank" rel="noreferrer"
						>{m.login_footer_github()}</a
					>
					{m.login_footer_tail()}
				</footer>
			</section>

			<section class="right" aria-hidden="true">
				<div class="cols">
					{#each columns as col, c (c)}
						<!-- A belt of covers that loops, like a tank tread: neighbours run in
					     opposite directions, each at its own slow pace. The covers repeat
					     once so the loop has no seam. -->
						<div class="col">
							<div
								class="belt"
								class:up={c % 2 === 0}
								style:animation-duration="{BELT_SECONDS[c % BELT_SECONDS.length]}s"
								style:animation-delay="-{c * 17}s"
							>
								{#each [...col, ...col] as cover, i (i)}
									<!-- The tint shows while the cover loads. -->
									<div
										class="tile"
										style:background={tints[(c * 3 + (i % col.length)) % tints.length]}
									>
										<img
											src={asset(`/books/${cover}.jpg`)}
											alt=""
											loading="lazy"
											decoding="async"
										/>
									</div>
								{/each}
							</div>
						</div>
					{/each}
				</div>
			</section>
		</div>
	{/if}
</div>

<style>
	/* Full-bleed under the header: cancel the main padding. */
	.login {
		margin: -28px -44px -40px;
		min-height: calc(100vh - 70px);
		display: flex;
		flex-direction: column;
	}
	.split {
		flex-grow: 1;
		display: grid;
		grid-template-columns: 1fr 1fr;
		min-height: 0;
	}
	.left {
		background: var(--bg-elev);
		display: grid;
		grid-template-rows: 1fr auto;
		justify-items: center;
		padding: 40px 32px 24px;
	}
	.content {
		align-self: center;
		width: min(360px, 100%);
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
		gap: 10px;
	}
	.logo {
		margin-bottom: 18px;
	}
	h1 {
		font: var(--text-h2);
		letter-spacing: var(--tracking-tight);
		margin: 0;
	}
	.content > p {
		margin: 0 0 24px;
	}
	.form {
		width: 100%;
		display: flex;
		flex-direction: column;
		gap: 10px;
		align-items: stretch;
	}
	.form input {
		height: 44px;
		padding: 0 16px;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--bg-elev);
		text-align: center;
	}
	.cta {
		height: 44px;
		border-radius: 999px;
		background: var(--primary);
		color: var(--bg-elev);
		font-weight: 600;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
	}
	.cta:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.handoff {
		width: 100%;
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 10px;
	}
	.handoff p {
		margin: 0;
	}
	/* Google's button is a 40px iframe at most 400px wide; the Apple button
	   takes the same size so the pair lines up. */
	.apple {
		width: 100%;
		max-width: 400px;
		height: 40px;
		align-self: center;
		background: #000;
		color: #fff;
	}
	/* White on a dark page, as Apple's guidelines ask; Google's follows. */
	:global(html[data-scheme='dark']) .apple {
		background: #fff;
		color: #000;
	}
	.social {
		width: 100%;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 10px;
	}
	.switch {
		margin: 4px 0 0;
		font: var(--text-paragraph-1);
	}
	.switch .link {
		padding: 6px 2px;
	}
	.create {
		width: 100%;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.create-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 12px;
		text-align: start;
	}
	.create-head h2 {
		margin: 0;
		font: var(--text-h4);
		font-weight: 700;
	}
	.create-head span {
		font: var(--text-paragraph-2);
		white-space: nowrap;
	}
	.create .form,
	.create-page .form {
		gap: 12px;
	}
	.create .form p,
	.create-page .form p {
		margin: 0;
	}
	.create .form p {
		text-align: start;
	}
	/* The two steps overlap in one cell and share its rows through subgrid:
	   each row (intro, field, button, foot) is as tall as the taller step's,
	   so even when one intro wraps to two lines nothing moves between steps.
	   The hidden labels are absolutely placed and take no row. */
	.steps {
		display: grid;
		grid-template-rows: repeat(4, auto);
		row-gap: 12px;
	}
	.steps > .form {
		grid-row: 1 / -1;
		grid-column: 1;
		display: grid;
		grid-template-rows: subgrid;
		visibility: hidden;
	}
	.steps > .form.current {
		visibility: visible;
	}
	.steps .form > p:first-child {
		align-self: center;
	}
	.step-foot {
		padding-top: 6px;
		display: grid;
		justify-items: center;
		gap: 4px;
	}
	/* Both steps' last rows have the same type size and height. */
	.foot-action {
		font: var(--text-paragraph-2);
		text-align: center;
	}
	.foot-action .link {
		padding: 6px 2px;
	}
	.step-foot p.small {
		font: var(--text-paragraph-2);
		text-align: center;
	}
	/* Secondary actions (Create a passkey, Cancel, Use a different account):
	   neutral, never the accent, so a red-accent theme can't make them read as
	   an error. */
	.link {
		color: var(--fg-muted);
		font-weight: 500;
		padding: 6px;
		text-decoration: underline;
		text-underline-offset: 3px;
		text-decoration-color: color-mix(in srgb, currentColor 40%, transparent);
	}
	.link:not(:disabled):hover {
		color: var(--fg);
	}
	.link:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.or {
		font: var(--text-paragraph-1);
		margin: 4px 0;
	}
	.google {
		display: flex;
		justify-content: center;
		width: 100%;
		max-width: 400px;
		min-height: 40px;
		align-self: center;
		/* Google's page inside the iframe is light; a dark page here would make
		   the browser paint the iframe opaque white behind the pill. */
		color-scheme: light;
	}
	.error {
		color: var(--danger);
		margin: 0;
	}
	.local {
		margin-top: 16px;
		font: var(--text-paragraph-2);
	}
	.foot {
		font: var(--text-paragraph-1);
		text-align: center;
		max-width: 420px;
	}
	.right {
		position: relative;
		background: var(--system-grouped-background);
		overflow: hidden;
	}
	/* Absolutely placed so the collage never sets the row height. */
	.cols {
		position: absolute;
		inset: 0 10px;
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 10px;
	}
	.col {
		min-width: 0;
	}
	/* Each half of the belt (the covers and one copy) is the same height, gaps
	   included thanks to the bottom padding, so moving by -50% loops seamlessly. */
	.belt {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding-bottom: 10px;
		animation: belt-down linear infinite;
		will-change: transform;
	}
	.belt.up {
		animation-name: belt-up;
	}
	@keyframes belt-up {
		from {
			transform: translateY(0);
		}
		to {
			transform: translateY(-50%);
		}
	}
	@keyframes belt-down {
		from {
			transform: translateY(-50%);
		}
		to {
			transform: translateY(0);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.belt {
			animation: none;
		}
	}
	.tile {
		aspect-ratio: 3 / 4;
		border-radius: 6px;
		overflow: hidden;
		box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
	}
	.tile img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	@media (max-width: 860px) {
		.split {
			grid-template-columns: 1fr;
		}
		.right {
			display: none;
		}
	}
	@media (max-width: 600px) {
		.login {
			margin: -16px -16px -16px;
		}
	}
	/* Hand-off from the desktop app: everything centered on the empty page. */
	.device {
		min-height: calc(100vh - 140px);
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 18px;
		padding: 40px 16px;
		text-align: center;
	}
	.device h1 {
		margin: 4px 0 0;
		font: var(--text-h2);
		letter-spacing: var(--tracking-tight);
	}
	.device-card {
		width: min(360px, 100%);
		box-sizing: border-box;
		display: grid;
		gap: 14px;
		justify-items: stretch;
		padding: 24px;
		border-radius: 16px;
		background: var(--bg-elev);
		border: 1px solid var(--border);
	}
	.device-card p {
		margin: 0;
	}
	.who {
		display: flex;
		align-items: center;
		gap: 12px;
		text-align: left;
	}
	.avatar {
		width: 40px;
		height: 40px;
		flex: none;
		border-radius: 50%;
		display: grid;
		place-items: center;
		background: var(--accent-soft);
		color: var(--accent);
		font-weight: 700;
	}
	.who-text {
		display: grid;
		gap: 2px;
		min-width: 0;
		font: var(--text-paragraph-2);
	}
	.who-text strong {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.done-mark {
		justify-self: center;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		background: var(--accent);
		color: var(--accent-fg);
	}
	.create-page {
		justify-content: flex-start;
		padding-top: clamp(40px, 12vh, 120px);
	}
	.create-page .device-card {
		width: 100%;
		max-width: 400px;
		padding: 28px;
	}
	.create-title {
		display: grid;
		gap: 4px;
	}
	.create-title h1 {
		margin: 4px 0 0;
	}
	.create-title span {
		font: var(--text-paragraph-2);
	}
	.device-note {
		margin: 0;
		max-width: 360px;
		font: var(--text-paragraph-2);
	}
</style>
