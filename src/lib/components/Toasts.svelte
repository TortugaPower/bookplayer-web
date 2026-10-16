<script lang="ts">
	import { toast } from './toast.svelte';

	// A plain fixed layer above the page. Popups open in the browser's top
	// layer, above everything, so while one is open the toasts move inside it
	// and show over it; otherwise a message from a popup's action would sit
	// hidden behind it. (Not a popover: Safari 26 doesn't paint one reliably.)
	let el = $state<HTMLDivElement>();
	let home: Node | null = null;

	function place() {
		if (!el) return;
		home ??= el.parentNode;
		const modals = document.querySelectorAll<HTMLDialogElement>('dialog[open]');
		// Fullscreen shows only its own element, so the toasts go inside it too.
		const target = modals.length ? modals[modals.length - 1] : (document.fullscreenElement ?? home);
		if (target && el.parentNode !== target) target.appendChild(el);
	}

	$effect(() => {
		if (toast.items.length) place();
	});

	// A popup closing or fullscreen ending takes the toasts back out to the page
	// (or the popup below).
	$effect(() => {
		const onClose = () => queueMicrotask(place);
		// `close` doesn't bubble, so listen while it travels down to the dialog.
		document.addEventListener('close', onClose, true);
		document.addEventListener('fullscreenchange', onClose);
		return () => {
			document.removeEventListener('close', onClose, true);
			document.removeEventListener('fullscreenchange', onClose);
		};
	});
</script>

<div bind:this={el} class="toasts" aria-live="polite" role="status">
	{#each toast.items as t (t.id)}
		<div class="toast" class:error={t.kind === 'error'}>
			<span class="text">{t.text}</span>
			{#if t.action}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- callers pass resolved hrefs -->
				<a class="action" href={t.action.href} onclick={() => toast.dismiss(t.id)}
					>{t.action.label}</a
				>
			{/if}
		</div>
	{/each}
</div>

<style>
	.toasts {
		position: fixed;
		z-index: 1000;
		left: 50%;
		bottom: calc(var(--player-height) + 16px);
		transform: translateX(-50%);
		/* Sized by the message, never wider than the window. */
		width: max-content;
		max-width: min(560px, calc(100vw - 32px));
		display: grid;
		justify-items: center;
		gap: 8px;
		pointer-events: none;
	}
	/* A video filling the now playing panel: up top, under its title bar and
	   clear of the floating controls. */
	:global(html[data-video-view]) .toasts {
		top: 76px;
		bottom: auto;
	}
	.toast {
		background: var(--fg);
		color: var(--bg);
		padding: 10px 16px;
		border-radius: 20px;
		box-shadow: var(--shadow);
		font-size: 14px;
		display: flex;
		align-items: center;
		gap: 14px;
	}
	/* A long message (say, a server error body) stays a few lines. */
	.toast .text {
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 4;
		line-clamp: 4;
		overflow: hidden;
	}
	/* The only part that takes clicks; the rest lets them through. */
	.action {
		pointer-events: auto;
		flex: none;
		font-weight: 600;
		color: var(--accent);
		text-decoration: none;
		white-space: nowrap;
	}
	.action:hover {
		text-decoration: underline;
	}
	.toast.error .action {
		color: inherit;
	}
	.toast.error {
		background: var(--danger);
		color: #fff;
	}
</style>
