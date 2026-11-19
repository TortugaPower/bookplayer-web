<script lang="ts">
	import Icon from './Icon.svelte';
	import { toast } from './toast.svelte';
	import { updates } from '$lib/state/updates.svelte';
	import { m } from '$lib/paraglide/messages';

	const uid = $props.id();
	const titleId = `update-title-${uid}`;
	const shown = $derived(
		(updates.phase === 'ready' && !updates.dismissed) || updates.phase === 'installing'
	);

	let card = $state<HTMLElement>();
	/** Where keyboard focus was before it moved into the card. */
	let cameFrom: HTMLElement | null = null;

	function onFocusIn(e: FocusEvent) {
		const from = e.relatedTarget;
		if (from instanceof HTMLElement && !card?.contains(from)) cameFrom = from;
	}

	/** The card is going away: if focus is in it, send it back where it came from. */
	function giveFocusBack() {
		if (!card?.contains(document.activeElement)) return;
		if (cameFrom?.isConnected) cameFrom.focus();
		cameFrom = null;
	}

	function later() {
		giveFocusBack();
		updates.dismiss();
	}

	/**
	 * A failed install hides the card, so say what happened. Where focus goes back
	 * to is read first: by the time install() returns, the card is already gone.
	 */
	async function restart() {
		const back = card?.contains(document.activeElement) ? cameFrom : null;
		await updates.install();
		if (updates.phase === 'error') {
			if (back?.isConnected) back.focus();
			cameFrom = null;
			toast.show(m.update_failed({ message: updates.error ?? '' }), 'error');
		}
	}
</script>

<!-- Always in the page, so screen readers hear it appear. -->
<div class="anchor" aria-live="polite">
	{#if shown}
		<section class="prompt" aria-labelledby={titleId} bind:this={card} onfocusin={onFocusIn}>
			<span class="badge" aria-hidden="true"><Icon name="download" size={20} /></span>
			<div class="text">
				<h2 id={titleId}>{m.update_ready_title()}</h2>
				<p>{m.update_ready_body({ version: updates.version ?? '' })}</p>
			</div>
			<div class="actions">
				<button type="button" class="btn" disabled={updates.phase === 'installing'} onclick={later}
					>{m.update_later()}</button
				>
				<button
					type="button"
					class="btn primary"
					disabled={updates.phase === 'installing'}
					onclick={restart}
					>{updates.phase === 'installing' ? m.update_installing() : m.update_restart()}</button
				>
			</div>
		</section>
	{/if}
</div>

<style>
	.anchor {
		position: fixed;
		z-index: 999;
		right: 16px;
		bottom: calc(var(--player-height) + 16px);
		width: min(340px, calc(100vw - 32px));
	}
	.prompt {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 12px 14px;
		padding: 16px;
		background: var(--bg-sheet);
		color: var(--fg);
		border: 1px solid var(--sheet-edge);
		border-radius: 16px;
		box-shadow: var(--shadow);
	}
	.badge {
		width: 36px;
		height: 36px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		background: var(--accent-soft);
		color: var(--accent);
	}
	h2 {
		font: var(--text-subheading);
		font-weight: 600;
		margin: 0 0 2px;
	}
	p {
		margin: 0;
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
	}
	.actions {
		grid-column: 1 / -1;
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
</style>
