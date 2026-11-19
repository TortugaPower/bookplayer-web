<script lang="ts">
	import Icon from './Icon.svelte';
	import { ALL_THEMES_UNLOCKED, can } from '$lib/core/auth/tier';
	import { session } from '$lib/state/session.svelte';
	import { tipJar } from '$lib/state/tip.svelte';
	import { m } from '$lib/paraglide/messages';

	let dialog = $state<HTMLDialogElement>();
	const uid = $props.id();
	const titleId = `tip-title-${uid}`;

	$effect(() => {
		if (!dialog) return;
		if (tipJar.open && !dialog.open) dialog.showModal();
		else if (!tipJar.open && dialog.open) dialog.close();
	});

	function close() {
		tipJar.open = false;
	}
</script>

<dialog
	bind:this={dialog}
	class="tip"
	aria-labelledby={titleId}
	onclose={() => {
		if (!dialog?.open) close();
	}}
	onclick={(e) => {
		if (e.target === dialog) close();
	}}
>
	<div class="inner">
		<div class="top">
			<button type="button" class="btn icon" aria-label={m.common_close()} onclick={close}
				><Icon name="close" size={20} /></button
			>
		</div>
		<div class="done">
			<span class="badge" aria-hidden="true"><Icon name="heart" size={28} /></span>
			<h2 id={titleId}>{m.tip_thanks()}</h2>
			<!-- Only once the tier says so: a signed-out tip unlocks nothing. -->
			<p class="muted">
				{!ALL_THEMES_UNLOCKED && can.themes(session.tier)
					? m.tip_thanks_unlocked()
					: m.tip_thanks_body()}
			</p>
			<button type="button" class="btn primary wide" onclick={close}>{m.common_ok()}</button>
		</div>
	</div>
</dialog>

<style>
	.tip {
		border: 0;
		padding: 0;
		background: transparent;
		width: 100%;
		max-width: min(400px, calc(100vw - 32px));
		max-height: calc(100vh - 32px);
	}
	.tip::backdrop {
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
	}
	.top {
		display: flex;
		justify-content: flex-end;
		margin: 0 -12px;
		min-height: 40px;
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
	.wide {
		width: 100%;
		min-height: 44px;
		font-weight: 600;
	}
	.done {
		display: grid;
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
	.done .wide {
		margin-top: 8px;
	}
</style>
