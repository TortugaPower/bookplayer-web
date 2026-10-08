<script lang="ts">
	import { toast } from './toast.svelte';

	// Popups open in the browser's top layer, above everything else. The toasts
	// are a popover so they live there too, and each new toast re-raises them
	// above whatever popup is open; otherwise a message from a popup's action
	// would sit hidden behind it.
	let el = $state<HTMLDivElement>();

	$effect(() => {
		const count = toast.items.length;
		if (!el || !el.showPopover) return;
		if (el.matches(':popover-open')) el.hidePopover();
		if (count) el.showPopover();
	});
</script>

<div bind:this={el} class="toasts" popover="manual" aria-live="polite" role="status">
	{#each toast.items as t (t.id)}
		<div class="toast" class:error={t.kind === 'error'}>{t.text}</div>
	{/each}
</div>

<style>
	.toasts {
		position: fixed;
		inset: auto;
		left: 50%;
		bottom: calc(var(--player-height) + 16px);
		transform: translateX(-50%);
		display: grid;
		gap: 8px;
		margin: 0;
		padding: 0;
		border: 0;
		background: transparent;
		overflow: visible;
		pointer-events: none;
	}
	.toasts:not(:popover-open) {
		display: none;
	}
	.toast {
		background: var(--fg);
		color: var(--bg);
		padding: 10px 16px;
		border-radius: 999px;
		box-shadow: var(--shadow);
		font-size: 14px;
	}
	.toast.error {
		background: var(--danger);
		color: #fff;
	}
</style>
