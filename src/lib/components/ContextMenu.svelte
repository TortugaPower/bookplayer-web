<script lang="ts" module>
	export type MenuEntry =
		| {
				label: string;
				icon?: string;
				danger?: boolean;
				disabled?: boolean;
				onselect: () => void;
		  }
		| 'separator';
</script>

<script lang="ts">
	/**
	 * A menu at a point: the right-click menu, and the one under a card's ⋯
	 * button. Modal to the pointer: a clear layer under it keeps everything else
	 * from hovering or taking a click, and a click or right-click there only
	 * closes the menu. Also closes on a pick, Escape, Tab, a wheel or touch
	 * scroll, or a resize; arrow keys move between items.
	 */
	import { tick } from 'svelte';
	import Icon from './Icon.svelte';

	let {
		x,
		y,
		flipY = y,
		align = 'start',
		label,
		items,
		opener,
		onclose
	}: {
		x: number;
		y: number;
		/** Where the bottom edge goes when there is no room below (above a button, not over it). */
		flipY?: number;
		/** 'end': the menu's right edge sits at x (under a button at the right). */
		align?: 'start' | 'end';
		label: string;
		items: MenuEntry[];
		/** Gets focus back on Escape. */
		opener?: HTMLElement | null;
		onclose: () => void;
	} = $props();

	let menu = $state<HTMLDivElement>();
	let pos = $state<{ left: number; top: number } | null>(null);

	// Measure, then place: flipped or nudged so it never leaves the window.
	$effect(() => {
		if (!menu) return;
		const { width, height } = menu.getBoundingClientRect();
		const margin = 8;
		let left = align === 'end' ? x - width : x;
		let top = y;
		if (top + height > innerHeight - margin) top = Math.max(margin, flipY - height);
		left = Math.min(Math.max(margin, left), innerWidth - width - margin);
		pos = { left, top };
		// Once shown: a hidden item cannot take focus.
		void tick().then(() => focusAt(0));
	});

	$effect(() => {
		const dismiss = () => onclose();
		// The user scrolling, not any scroll: one still settling as the menu opens must not close it.
		const scrolled = (e: Event) => {
			if (!menu?.contains(e.target as Node)) onclose();
		};
		window.addEventListener('resize', dismiss);
		window.addEventListener('blur', dismiss);
		window.addEventListener('wheel', scrolled, { passive: true });
		window.addEventListener('touchmove', scrolled, { passive: true });
		return () => {
			window.removeEventListener('resize', dismiss);
			window.removeEventListener('blur', dismiss);
			window.removeEventListener('wheel', scrolled);
			window.removeEventListener('touchmove', scrolled);
		};
	});

	function buttons() {
		return [...(menu?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
	}

	function focusAt(i: number) {
		const all = buttons();
		all[(i + all.length) % all.length]?.focus();
	}

	function onkeydown(e: KeyboardEvent) {
		const all = buttons();
		const i = all.indexOf(document.activeElement as HTMLButtonElement);
		if (e.key === 'ArrowDown') focusAt(i + 1);
		else if (e.key === 'ArrowUp') focusAt(i < 0 ? -1 : i - 1);
		else if (e.key === 'Home') focusAt(0);
		else if (e.key === 'End') focusAt(-1);
		else if (e.key === 'Escape') {
			onclose();
			opener?.focus();
		} else if (e.key === 'Tab') onclose();
		else return;
		if (e.key !== 'Tab') e.preventDefault();
	}
</script>

<div
	class="context-backdrop"
	role="presentation"
	onclick={onclose}
	oncontextmenu={(e) => {
		e.preventDefault();
		onclose();
	}}
></div>
<div
	bind:this={menu}
	class="context-menu"
	role="menu"
	tabindex="-1"
	aria-label={label}
	style:left="{pos?.left ?? 0}px"
	style:top="{pos?.top ?? 0}px"
	style:visibility={pos ? 'visible' : 'hidden'}
	{onkeydown}
	oncontextmenu={(e) => e.preventDefault()}
>
	{#each items as entry, i (i)}
		{#if entry === 'separator'}
			<hr />
		{:else}
			<button
				type="button"
				role="menuitem"
				tabindex="-1"
				class:danger={entry.danger}
				disabled={entry.disabled}
				onpointerenter={(e) => e.currentTarget.focus()}
				onclick={() => {
					onclose();
					entry.onselect();
				}}
			>
				{#if entry.icon}<Icon name={entry.icon} size={18} />{/if}{entry.label}
			</button>
		{/if}
	{/each}
</div>

<style>
	.context-backdrop {
		position: fixed;
		inset: 0;
		z-index: 60;
	}
	.context-menu {
		position: fixed;
		/* Above the player bar and the now playing panel; sheets are in the top layer. */
		z-index: 61;
		min-width: 220px;
		max-width: min(320px, calc(100vw - 16px));
		display: grid;
		padding: 6px;
		border-radius: 14px;
		background: var(--bg-sheet);
		border: 1px solid var(--sheet-edge);
		box-shadow:
			0 12px 32px rgba(20, 20, 40, 0.18),
			0 2px 6px rgba(20, 20, 40, 0.08);
		outline: none;
	}
	button {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 9px 12px;
		border-radius: 9px;
		color: var(--fg);
		font: var(--text-paragraph-1);
		font-weight: 500;
		text-align: left;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	button :global(svg) {
		flex: none;
		color: var(--fg-muted);
	}
	button:hover:not(:disabled),
	button:focus-visible {
		background: var(--accent-soft);
		outline: none;
	}
	button:disabled {
		opacity: 0.45;
		cursor: default;
	}
	.danger,
	.danger :global(svg) {
		color: var(--danger);
	}
	hr {
		border: 0;
		height: 1px;
		background: var(--border);
		margin: 4px 8px;
	}
</style>
