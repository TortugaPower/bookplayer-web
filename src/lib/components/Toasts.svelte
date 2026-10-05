<script lang="ts">
	import { toast } from './toast.svelte';
</script>

<div class="toasts" aria-live="polite" role="status">
	{#each toast.items as t (t.id)}
		<div class="toast" class:error={t.kind === 'error'}>{t.text}</div>
	{/each}
</div>

<style>
	.toasts {
		position: fixed;
		left: 50%;
		bottom: calc(var(--player-height) + 16px);
		transform: translateX(-50%);
		display: grid;
		gap: 8px;
		z-index: 50;
		pointer-events: none;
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
