<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Icon from './Icon.svelte';
	import VideoSurface from './VideoSurface.svelte';
	import { player, playerView } from '$lib/state/player.svelte';
	import { video } from '$lib/state/video.svelte';
	import { settings } from '$lib/state/settings.svelte';
	import { formatDuration } from '$lib/core/time';
	import { toast } from './toast.svelte';
	import { m } from '$lib/paraglide/messages';
	import { nowPlaying, nowPlayingClick } from '$lib/state/now-playing.svelte';

	const s = $derived(playerView.s);
	const chapter = $derived(playerView.currentChapter);
	// The book page hosts the video itself.
	const onDetail = $derived(nowPlaying.open || page.url.pathname === '/login');
	const show = $derived(
		s.item !== null && s.isVideo && video.visible && !onDetail && !video.expanded
	);
	const theater = $derived(s.item !== null && s.isVideo && video.expanded && !onDetail);

	// Leaving the page (for example to the book page) ends theater mode.
	$effect(() => {
		void page.url.pathname;
		video.expanded = false;
	});

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape' && video.expanded) video.expanded = false;
	}
	const pct = $derived(s.duration > 0 ? (s.position / s.duration) * 100 : 0);

	let corner = $state(settings.value.video_panel_corner);
	let dragging = $state(false);
	let dragX = $state(0);
	let dragY = $state(0);
	let panel = $state<HTMLDivElement>();

	function hide() {
		video.visible = false;
		toast.show(m.video_hidden_toast());
	}

	// Drag anywhere on the header; snap to the nearest corner on release.
	function onPointerDown(e: PointerEvent) {
		if ((e.target as HTMLElement).closest('button')) return;
		dragging = true;
		dragX = e.clientX;
		dragY = e.clientY;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}
	function onPointerMove(e: PointerEvent) {
		if (!dragging || !panel) return;
		panel.style.transform = `translate(${e.clientX - dragX}px, ${e.clientY - dragY}px)`;
	}
	function onPointerUp(e: PointerEvent) {
		if (!dragging || !panel) return;
		dragging = false;
		panel.style.transform = '';
		const right = e.clientX > window.innerWidth / 2;
		const bottom = e.clientY > window.innerHeight / 2;
		corner = `${bottom ? 'bottom' : 'top'}-${right ? 'right' : 'left'}` as typeof corner;
		settings.set('video_panel_corner', corner);
	}
</script>

<svelte:window onkeydown={onKey} />

{#if theater}
	<div class="theater" role="region" aria-label={m.video_tag()}>
		<VideoSurface />
		<div class="theater-top">
			<div class="theater-meta">
				<div class="title">{s.item?.title}</div>
				<div class="sub">{chapter?.title ?? s.item?.author ?? ''}</div>
			</div>
			<span class="actions">
				{#if video.supported}
					<button
						type="button"
						class="tool"
						onclick={() => video.enterPip()}
						aria-label={m.video_pip()}><Icon name="pip" size={22} /></button
					>
				{/if}
				{#if s.item}
					<a
						class="tool"
						href={resolve('/book/[uuid]', { uuid: s.item.uuid })}
						onclick={(e) => s.item && nowPlayingClick(e, s.item.uuid)}
						aria-label={m.video_open_book()}><Icon name="list" size={22} /></a
					>
				{/if}
				<button
					type="button"
					class="tool"
					onclick={() => (video.expanded = false)}
					aria-label={m.video_collapse()}><Icon name="collapse" size={22} /></button
				>
				<button
					type="button"
					class="tool"
					onclick={() => {
						video.expanded = false;
						hide();
					}}
					aria-label={m.video_hide()}><Icon name="close" size={22} /></button
				>
			</span>
		</div>
	</div>
{/if}

{#if show}
	<div
		bind:this={panel}
		class="panel {corner}"
		class:dragging
		role="region"
		aria-label={m.video_tag()}
	>
		{#if video.pip}
			<div class="pip-placeholder">
				<Icon name="pip" size={40} />
				<div class="pip-title">{m.video_pip_active()}</div>
				<div class="pip-actions">
					<button type="button" class="btn primary" onclick={() => video.exitPip()}
						>{m.video_pip_return()}</button
					>
					<button type="button" class="btn ghost" onclick={hide}>{m.video_pip_hide()}</button>
				</div>
			</div>
		{:else}
			<div class="stage">
				<VideoSurface />
				<div
					class="top"
					role="presentation"
					onpointerdown={onPointerDown}
					onpointermove={onPointerMove}
					onpointerup={onPointerUp}
				>
					<span class="handle"><Icon name="drag" size={16} /> {m.video_drag()}</span>
					<span class="actions">
						{#if video.supported}
							<button
								type="button"
								class="tool"
								onclick={() => video.enterPip()}
								aria-label={m.video_pip()}><Icon name="pip" size={20} /></button
							>
						{/if}
						<button
							type="button"
							class="tool"
							onclick={() => (video.expanded = true)}
							aria-label={m.video_expand()}
						>
							<Icon name="expand" size={20} />
						</button>
						<button type="button" class="tool" onclick={hide} aria-label={m.video_hide()}
							><Icon name="close" size={20} /></button
						>
					</span>
				</div>
				<button
					type="button"
					class="center"
					onclick={() => player.toggle()}
					aria-label={s.playing ? m.player_pause() : m.player_play()}
				>
					<Icon name={s.playing ? 'pause' : 'play'} size={26} />
				</button>
				<div class="progress" aria-hidden="true"><div class="fill" style:width="{pct}%"></div></div>
			</div>
			<div class="footer">
				<div class="meta">
					<div class="title">{s.item?.title}</div>
					<div class="sub">{chapter?.title ?? s.item?.author ?? ''}</div>
				</div>
				<div class="time">{formatDuration(s.position)} / {formatDuration(s.duration)}</div>
			</div>
		{/if}
	</div>
{/if}

<style>
	/* Theater: everything above the player bar. */
	.theater {
		position: fixed;
		left: 0;
		right: 0;
		top: 0;
		bottom: var(--player-height);
		background: #000;
		z-index: 24;
	}
	.theater-top {
		position: absolute;
		left: 0;
		right: 0;
		top: 0;
		height: 64px;
		padding: 0 16px 0 24px;
		background: linear-gradient(rgba(0, 0, 0, 0.6), rgba(0, 0, 0, 0));
		display: flex;
		align-items: center;
		justify-content: space-between;
		color: #fff;
		opacity: 0;
		transition: opacity 0.15s;
	}
	.theater:hover .theater-top,
	.theater-top:focus-within {
		opacity: 1;
	}
	.theater-meta {
		min-width: 0;
	}
	.theater-meta .title {
		font: var(--text-h4);
	}
	.theater-meta .sub {
		font: var(--text-paragraph-2);
		color: #a5a5ab;
	}
	.panel {
		position: fixed;
		width: min(400px, calc(100vw - 48px));
		border-radius: 12px;
		overflow: hidden;
		background: #000;
		box-shadow: 0 16px 40px rgba(0, 0, 0, 0.28);
		z-index: 25;
		display: flex;
		flex-direction: column;
		transition: box-shadow 0.12s;
	}
	.panel.dragging {
		transition: none;
		box-shadow: 0 24px 60px rgba(0, 0, 0, 0.4);
	}
	/* On dark palettes a dark shadow vanishes into the page: add a hairline and a wider, denser shadow. */
	:global([data-scheme='dark']) .panel {
		box-shadow:
			0 0 0 1px rgba(255, 255, 255, 0.14),
			0 20px 60px rgba(0, 0, 0, 0.7),
			0 4px 16px rgba(0, 0, 0, 0.6);
	}
	:global([data-scheme='dark']) .panel.dragging {
		box-shadow:
			0 0 0 1px rgba(255, 255, 255, 0.18),
			0 30px 80px rgba(0, 0, 0, 0.8);
	}
	.bottom-right {
		right: 24px;
		bottom: calc(var(--player-height) + 24px);
	}
	.bottom-left {
		left: 24px;
		bottom: calc(var(--player-height) + 24px);
	}
	.top-right {
		right: 24px;
		top: 94px;
	}
	.top-left {
		left: 24px;
		top: 94px;
	}
	.stage {
		position: relative;
		aspect-ratio: 16 / 9;
	}
	.top {
		position: absolute;
		left: 0;
		right: 0;
		top: 0;
		height: 44px;
		padding: 0 8px 0 12px;
		background: linear-gradient(rgba(0, 0, 0, 0.55), rgba(0, 0, 0, 0));
		display: flex;
		align-items: center;
		justify-content: space-between;
		color: #fff;
		cursor: grab;
		opacity: 0;
		transition: opacity 0.12s;
		touch-action: none;
	}
	.dragging .top {
		cursor: grabbing;
	}
	.panel:hover .top,
	.top:focus-within {
		opacity: 1;
	}
	.handle {
		display: flex;
		align-items: center;
		gap: 8px;
		font: var(--text-paragraph-1);
		font-weight: 500;
		opacity: 0.9;
	}
	.actions {
		display: flex;
		gap: 2px;
	}
	.tool {
		width: 36px;
		height: 36px;
		display: grid;
		place-items: center;
		color: #fff;
		border-radius: 8px;
	}
	.tool:hover {
		background: rgba(255, 255, 255, 0.15);
	}
	.center {
		position: absolute;
		left: 50%;
		top: 50%;
		width: 56px;
		height: 56px;
		margin: -28px 0 0 -28px;
		border-radius: 50%;
		background: rgba(0, 0, 0, 0.45);
		color: #fff;
		display: grid;
		place-items: center;
		opacity: 0;
		transition: opacity 0.12s;
	}
	.panel:hover .center,
	.center:focus-visible {
		opacity: 1;
	}
	.progress {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 3px;
		background: rgba(255, 255, 255, 0.25);
	}
	.fill {
		height: 100%;
		background: var(--accent-2);
	}
	.footer {
		padding: 10px 14px 12px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		background: #1a1b1e;
		color: #fff;
	}
	.meta {
		min-width: 0;
	}
	.title,
	.sub {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.title {
		font: var(--text-paragraph-2);
		font-weight: 600;
	}
	.sub {
		font: var(--text-paragraph-1);
		color: #a5a5ab;
	}
	.time {
		font: var(--text-paragraph-1);
		color: #a5a5ab;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.pip-placeholder {
		aspect-ratio: 16 / 9;
		background: #242320;
		color: #fafafa;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 14px;
	}
	.pip-placeholder :global(svg) {
		color: #8f8e95;
	}
	.pip-title {
		font: var(--text-h4);
	}
	.pip-actions {
		display: flex;
		gap: 10px;
	}
	.ghost {
		background: transparent;
		border: 1px solid #434448;
		color: #fafafa;
	}
</style>
