<script lang="ts">
	import type { Snippet } from 'svelte';
	import Icon from './Icon.svelte';
	import { m } from '$lib/paraglide/messages';

	let {
		open = $bindable(false),
		title,
		children,
		onclose,
		width = 520
	}: {
		open?: boolean;
		title: string;
		children: Snippet;
		onclose?: () => void;
		/** The widest the sheet gets, in px; it still leaves a margin on small screens. */
		width?: number;
	} = $props();

	let dialog = $state<HTMLDialogElement>();
	const uid = $props.id();
	const titleId = `sheet-title-${uid}`;

	$effect(() => {
		if (!dialog) return;
		if (open && !dialog.open) dialog.showModal();
		else if (!open && dialog.open) dialog.close();
	});

	function close() {
		open = false;
		onclose?.();
	}
</script>

<dialog
	bind:this={dialog}
	class="sheet"
	style:--sheet-width="{width}px"
	aria-labelledby={titleId}
	onclose={() => {
		// The event lands a task after dialog.close(); if the sheet was reopened
		// in between, it is stale and must not shut it again.
		if (!dialog?.open) close();
	}}
	onclick={(e) => {
		if (e.target === dialog) close();
	}}
>
	<div class="inner">
		<header>
			<h2 id={titleId}>{title}</h2>
			<button type="button" class="btn icon" onclick={close} aria-label={m.common_close()}>
				<Icon name="close" />
			</button>
		</header>
		<div class="body">
			{@render children()}
		</div>
	</div>
</dialog>

<style>
	.sheet {
		border: 0;
		padding: 0;
		background: transparent;
		max-width: min(var(--sheet-width), calc(100vw - 32px));
		width: 100%;
		max-height: calc(100vh - 32px);
	}
	.sheet::backdrop {
		background: var(--backdrop);
		backdrop-filter: blur(2px);
	}
	.inner {
		background: var(--bg-sheet);
		color: var(--fg);
		border-radius: 14px;
		border: 1px solid var(--sheet-edge);
		box-shadow: var(--shadow);
		display: grid;
		/* The column may shrink below its content: long unbreakable text (a file
		   name) clips inside the sheet instead of widening it past its frame. */
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: auto 1fr;
		max-height: calc(100vh - 32px);
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 12px 12px 8px 20px;
		border-bottom: 1px solid var(--border);
	}
	h2 {
		margin: 0;
		font-size: 17px;
	}
	.body {
		padding: 16px 20px 20px;
		overflow: auto;
	}
</style>
