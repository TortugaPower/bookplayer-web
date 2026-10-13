<script lang="ts">
	import { resolve } from '$app/paths';
	import { cubicOut } from 'svelte/easing';
	import Artwork from '$lib/components/Artwork.svelte';
	import VideoSurface from '$lib/components/VideoSurface.svelte';
	import { video } from '$lib/state/video.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import PlayerControls from '$lib/components/PlayerControls.svelte';
	import Sheet from '$lib/components/Sheet.svelte';
	import BookmarksSheet from '$lib/components/BookmarksSheet.svelte';
	import SleepSheet from '$lib/components/SleepSheet.svelte';
	import SpeedSheet from '$lib/components/SpeedSheet.svelte';
	import { player, playerView } from '$lib/state/player.svelte';
	import * as repo from '$lib/core/library/repository';
	import { ItemType, type LibraryItem } from '$lib/core/types';
	import { formatDuration } from '$lib/core/time';
	import { addBookmark } from '$lib/core/library/bookmarks';
	import { toast } from '$lib/components/toast.svelte';
	import { m } from '$lib/paraglide/messages';
	import { followNowPlaying } from '$lib/state/now-playing.svelte';

	/**
	 * The book page as a full-window panel that slides up over whatever page is
	 * open, like Apple Music's now playing. The X, Escape or Back closes it.
	 */
	let { uuid, onclose }: { uuid: string; onclose: (book: LibraryItem | null) => void } = $props();
	let closeButton = $state<HTMLButtonElement>();
	let book = $state<LibraryItem | null>(null);
	let showSleep = $state(false);
	let showSpeed = $state(false);
	let showBookmarks = $state(false);

	const s = $derived(playerView.s);
	const isLoaded = $derived(s.item?.uuid === uuid);
	const chapter = $derived(isLoaded ? playerView.currentChapter : null);
	const crumbs = $derived(book ? book.relativePath.split('/').slice(0, -1) : []);

	// Load the book paused if it is not the current one, so the card controls work.
	$effect(() => {
		let cancelled = false;
		repo.getItem(uuid).then(async (item) => {
			if (cancelled || !item) return;
			book = item;
			if (player.state.item?.uuid !== item.uuid && item.type !== ItemType.FOLDER) {
				const parent = item.parentFolderUuid
					? ((await repo.getItem(item.parentFolderUuid)) ?? null)
					: null;
				const siblings = await repo.sortedChildren(parent);
				await player.load(item, { siblings });
			}
		});
		const off = repo.onLibraryChange(() => {
			repo.getItem(uuid).then((item) => {
				if (!cancelled && item) book = item;
			});
		});
		return () => {
			cancelled = true;
			off();
		};
	});

	async function bookmark() {
		if (!s.item) return;
		const b = await addBookmark(s.item, s.position);
		toast.show(b ? m.player_bookmark_added() : m.player_bookmark_exists());
	}

	function crumbHref(index: number) {
		return resolve('/library/[...path]', { path: crumbs.slice(0, index + 1).join('/') });
	}

	// When the book shown here was playing and playback moves on to another
	// (the next item in the folder), the panel follows it.
	let shownWasPlaying = false;
	$effect(() => {
		const playing = playerView.s.item?.uuid;
		if (!playing) return;
		if (playing === uuid) shownWasPlaying = true;
		else if (shownWasPlaying) followNowPlaying(playing);
	});

	function close() {
		onclose(book);
	}

	// Escape closes the panel, unless a popup or theater video has it.
	function onKey(e: KeyboardEvent) {
		if (e.key !== 'Escape' || video.expanded || document.querySelector('dialog[open]')) return;
		close();
	}

	// The page behind keeps its scroll position and doesn't scroll under the panel.
	$effect(() => {
		const root = document.documentElement;
		const before = root.style.overflow;
		root.style.overflow = 'hidden';
		closeButton?.focus();
		return () => {
			root.style.overflow = before;
		};
	});

	// Svelte passes the element; the slide doesn't need it.
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	function slideUp(_node: Element) {
		const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
		return {
			duration: still ? 0 : 420,
			easing: cubicOut,
			css: (t: number) => `transform: translateY(${(1 - t) * 100}%)`
		};
	}
</script>

<svelte:window onkeydown={onKey} />

<div
	class="now-playing"
	role="dialog"
	aria-modal="true"
	aria-label={book?.title ?? m.detail_open()}
	transition:slideUp|global
>
	<div class="bar">
		<button
			bind:this={closeButton}
			type="button"
			class="close"
			onclick={close}
			aria-label={m.common_close()}><Icon name="close" size={22} /></button
		>
	</div>
	<div class="content">
		{#if book}
			<nav class="crumbs" aria-label={m.detail_breadcrumb_library()}>
				<a href={resolve('/library')}>{m.detail_breadcrumb_library()}</a>
				{#each crumbs as c, i (i)}
					<span class="sep" aria-hidden="true">›</span><a href={crumbHref(i)}>{c}</a>
				{/each}
				<span class="sep" aria-hidden="true">›</span>
				<span class="here" aria-current="page">{book.title}</span>
				{#if chapter && (s.timeline?.chapters.length ?? 0) > 1}<span class="sep" aria-hidden="true"
						>›</span
					><span class="muted">{chapter.title}</span>{/if}
			</nav>

			<div class="detail">
				<section class="card player">
					{#if isLoaded && s.isVideo}
						<div class="video">
							{#if video.pip}
								<div class="pip-placeholder">
									<Icon name="pip" size={36} />
									<span>{m.video_pip_active()}</span>
									<button type="button" class="btn primary" onclick={() => video.exitPip()}
										>{m.video_pip_return()}</button
									>
								</div>
							{:else}
								<VideoSurface />
								<div class="video-top">
									{#if video.supported}
										<button
											type="button"
											class="vtool"
											onclick={() => video.enterPip()}
											aria-label={m.video_pip()}><Icon name="pip" size={20} /></button
										>
									{/if}
									<a
										class="vtool"
										href={resolve('/library')}
										onclick={() => (video.visible = true)}
										aria-label={m.video_pop_out()}><Icon name="expand" size={20} /></a
									>
									<button
										type="button"
										class="vtool"
										onclick={() => video.fullscreen()}
										aria-label={m.video_fullscreen()}><Icon name="fullscreen" size={20} /></button
									>
								</div>
							{/if}
						</div>
					{:else}
						<!-- Full-width stage: a blurred, stretched copy of the artwork behind the real cover. -->
						<div class="cover-stage">
							<div class="cover-blur" aria-hidden="true"><Artwork item={book} fill /></div>
							<div class="cover"><Artwork item={book} fill /></div>
						</div>
					{/if}
					<div class="titles">
						<div>
							<h1 title={book.title}>{book.title}</h1>
							<p class="muted" title={book.author || undefined}>{book.author ?? ''}</p>
						</div>
						<button
							type="button"
							class="square"
							onclick={bookmark}
							aria-label={m.player_add_bookmark()}><Icon name="bookmarkOutline" size={22} /></button
						>
					</div>
					{#if isLoaded}
						<PlayerControls size="large" />
					{/if}
					<div class="tools">
						<div class="left">
							<button
								type="button"
								class="square text"
								onclick={() => (showSpeed = true)}
								aria-label={m.player_speed()}
								>{s.speed.toFixed(s.speed * 10 === Math.round(s.speed * 10) ? 1 : 2)}x</button
							>
							<button
								type="button"
								class="square"
								class:active={s.sleep.kind !== 'off'}
								onclick={() => (showSleep = true)}
								aria-label={m.player_sleep()}
							>
								{#if s.sleep.kind === 'countdown' && s.sleepRemaining !== null}<span class="small"
										>{formatDuration(s.sleepRemaining)}</span
									>{:else}<Icon name="sleep" size={22} />{/if}
							</button>
						</div>
						<label class="volume">
							<Icon name="volume" size={22} />
							<input
								type="range"
								class="bp-range"
								style:--fill="{s.volume * 100}%"
								min="0"
								max="1"
								step="0.02"
								value={s.volume}
								oninput={(e) => player.setVolume((e.target as HTMLInputElement).valueAsNumber)}
								aria-label={m.player_volume()}
							/>
						</label>
					</div>
				</section>

				<section class="card chapters">
					<div class="chapters-head">
						<h2>{m.detail_chapters()}</h2>
						<button type="button" class="link" onclick={() => (showBookmarks = true)}
							>{m.player_bookmarks()}</button
						>
					</div>
					<ol>
						{#each s.timeline?.chapters ?? [] as ch (ch.index)}
							<li class:current={ch.index === s.chapterIndex}>
								<button
									type="button"
									onclick={() => player.seekToChapter(ch.index)}
									aria-current={ch.index === s.chapterIndex ? 'true' : undefined}
								>
									<span class="num">
										{#if ch.index === s.chapterIndex}<Icon
												name="play"
												size={18}
											/>{:else}{ch.index + 1}{/if}
									</span>
									<span class="name">{ch.title}</span>
									<span class="dur muted"
										>{m.detail_duration({ duration: formatDuration(ch.duration) })}</span
									>
								</button>
							</li>
						{/each}
					</ol>
				</section>
			</div>

			<Sheet bind:open={showSleep} title={m.player_sleep()}
				><SleepSheet ondone={() => (showSleep = false)} /></Sheet
			>
			<Sheet bind:open={showSpeed} title={m.player_speed()}><SpeedSheet /></Sheet>
			<Sheet bind:open={showBookmarks} title={m.player_bookmarks()}>
				<BookmarksSheet
					onselect={() => (showBookmarks = false)}
					onchapters={() => (showBookmarks = false)}
				/>
			</Sheet>
		{:else}
			<!-- Shaped like the page: breadcrumb, player card, chapter list. -->
			<div class="skel" aria-busy="true">
				<span class="visually-hidden">{m.common_loading()}…</span>
				<span class="skel-line skel-crumb shimmer" aria-hidden="true"></span>
				<div class="detail" aria-hidden="true">
					<section class="card skel-player">
						<span class="skel-art shimmer"></span>
						<span class="skel-line shimmer"></span>
						<span class="skel-line short shimmer"></span>
						<span class="skel-bar shimmer"></span>
					</section>
					<section class="card skel-chapters">
						{#each Array.from({ length: 7 }, (_, i) => i) as i (i)}
							<span class="skel-row shimmer"></span>
						{/each}
					</section>
				</div>
			</div>
		{/if}
	</div>
</div>

<style>
	.now-playing {
		position: fixed;
		inset: 0;
		z-index: 50;
		/* Frosted glass: the library stays faintly visible behind the panel. */
		background: color-mix(in srgb, var(--bg) 55%, transparent);
		-webkit-backdrop-filter: blur(30px) saturate(1.8);
		backdrop-filter: blur(30px) saturate(1.8);
		overflow: auto;
		overscroll-behavior: contain;
	}
	@media (prefers-reduced-transparency: reduce) {
		.now-playing {
			background: var(--bg);
			-webkit-backdrop-filter: none;
			backdrop-filter: none;
		}
	}
	/* The X stays in reach while the chapters scroll. */
	.bar {
		position: sticky;
		top: 0;
		z-index: 1;
		height: 0;
		display: flex;
		justify-content: flex-end;
		/* Same width and side padding as .content, so the X lines up with the cards' right edge. */
		max-width: 1600px;
		margin: 0 auto;
		padding: 0 44px;
	}
	.close {
		margin-top: 20px;
		width: 44px;
		height: 44px;
		border-radius: 999px;
		display: grid;
		place-items: center;
		color: var(--fg);
		background: color-mix(in srgb, var(--bg-elev) 85%, transparent);
		border: 1px solid var(--border);
		backdrop-filter: blur(8px);
	}
	.close:hover {
		background: var(--bg-sunken);
	}
	.content {
		max-width: 1600px;
		margin: 0 auto;
		padding: 28px 44px 40px;
	}
	/* Same size as the library and server page titles: earlier steps muted,
	   the book itself in the title color. */
	.crumbs {
		display: flex;
		align-items: baseline;
		gap: 2px 8px;
		font: var(--text-h2);
		letter-spacing: var(--tracking-tight);
		margin: 0 0 24px;
		padding-right: 56px;
		flex-wrap: wrap;
		min-height: var(--control-h);
	}
	.crumbs a {
		color: var(--fg-muted);
		text-decoration: none;
	}
	.crumbs a:hover {
		color: var(--fg);
	}
	.crumbs .sep {
		color: var(--fg-muted);
	}
	.here {
		color: var(--fg);
	}
	.detail {
		/* Design proportion: player card about 38% of the width, chapters 62%. */
		display: grid;
		grid-template-columns: minmax(300px, 38fr) minmax(320px, 62fr);
		gap: 32px;
		align-items: start;
	}
	.card {
		padding: 28px;
	}
	.player {
		display: grid;
		/* A track that may shrink below its content, so a one-line title clips
		   instead of widening the card. */
		grid-template-columns: minmax(0, 1fr);
		min-width: 0;
		gap: 14px;
	}
	.cover-stage {
		/* Square by default, but never taller than what leaves the controls above the
		   fold: 460px is the rest of the panel (breadcrumb, titles, controls, padding). */
		position: relative;
		width: 100%;
		aspect-ratio: 1;
		max-height: max(220px, calc(100dvh - 460px));
		border-radius: 12px;
		overflow: hidden;
		background: #000;
	}
	.cover-blur {
		position: absolute;
		inset: -24px;
		filter: blur(28px) saturate(1.25) brightness(0.7);
		transform: scale(1.15);
	}
	.cover-blur :global(.art) {
		width: 100%;
		height: 100%;
	}
	.cover-blur :global(img) {
		object-fit: cover;
	}
	.cover {
		position: absolute;
		top: 0;
		left: 50%;
		transform: translateX(-50%);
		height: 100%;
		aspect-ratio: 1;
		border-radius: 12px;
		overflow: hidden;
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
	}
	.cover :global(.art) {
		width: 100% !important;
		height: 100% !important;
		border-radius: 0;
	}
	.video {
		position: relative;
		width: 100%;
		/* The same stage as the cover, so the card keeps its shape for audio and
		   video alike; the video fits inside it on black. */
		aspect-ratio: 1;
		max-height: max(220px, calc(100dvh - 460px));
		border-radius: 12px;
		overflow: hidden;
		background: #000;
	}
	/* Pinned to the stage: a 100% height would follow the uncapped square, not
	   the max-height, and push the picture off center. */
	.video > :global(.surface) {
		position: absolute;
		inset: 0;
		height: auto;
	}
	.video-top {
		position: absolute;
		left: 0;
		right: 0;
		top: 0;
		height: 44px;
		padding: 0 8px;
		background: linear-gradient(rgba(0, 0, 0, 0.55), rgba(0, 0, 0, 0));
		display: flex;
		align-items: center;
		justify-content: flex-end;
		opacity: 0;
		transition: opacity 0.12s;
	}
	.video:hover .video-top,
	.video-top:focus-within {
		opacity: 1;
	}
	.vtool {
		width: 36px;
		height: 36px;
		display: grid;
		place-items: center;
		color: #fff;
		border-radius: 8px;
	}
	.vtool:hover {
		background: rgba(255, 255, 255, 0.15);
	}
	.pip-placeholder {
		width: 100%;
		height: 100%;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 12px;
		background: #242320;
		color: #fafafa;
	}
	.pip-placeholder :global(svg) {
		color: #8f8e95;
	}
	.titles {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	/* Always one title line and one author line, so the card keeps its height
	   from book to book. */
	.titles > div {
		min-width: 0;
	}
	h1,
	.titles p {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	h1 {
		font: var(--text-h3);
		letter-spacing: var(--tracking-tight);
		margin: 0 0 2px;
	}
	.titles p {
		margin: 0;
		min-height: 1lh;
	}
	.square {
		width: 56px;
		height: 56px;
		border-radius: 12px;
		border: 1px solid var(--border);
		background: var(--bg-elev);
		display: grid;
		place-items: center;
		color: var(--fg-muted);
	}
	.square:hover {
		background: var(--bg-sunken);
		color: var(--fg);
	}
	.square.text {
		font-weight: 600;
		color: var(--fg);
	}
	.square.active {
		color: var(--accent);
		border-color: var(--accent);
	}
	.small {
		font-size: 11px;
		font-weight: 600;
	}
	.tools {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}
	.left {
		display: flex;
		gap: 12px;
	}
	.volume {
		display: flex;
		align-items: center;
		gap: 8px;
		color: var(--fg-muted);
	}
	.volume input {
		width: 110px;
		flex: none;
	}
	.chapters-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		margin: 8px 24px 32px;
	}
	.chapters h2 {
		font: var(--text-h1);
		letter-spacing: var(--tracking-tight);
		margin: 0;
	}
	.link {
		color: var(--accent);
		font: var(--text-paragraph-2);
		font-weight: 500;
	}
	.link:hover {
		text-decoration: underline;
	}
	ol {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		border-bottom: 1px solid var(--border);
	}
	li button {
		width: 100%;
		display: grid;
		grid-template-columns: 40px 1fr auto;
		align-items: center;
		gap: 16px;
		padding: 22px 24px;
		text-align: left;
		font: var(--text-subheading);
	}
	li button:hover {
		background: var(--bg);
	}
	.num {
		font-weight: 600;
		display: grid;
		place-items: center;
		justify-items: start;
	}
	.current .num,
	.current .name {
		color: var(--accent-2);
		font-weight: 600;
	}
	.dur {
		font-size: 14px;
		white-space: nowrap;
	}
	@media (max-width: 600px) {
		.content {
			padding: 16px;
		}
		.bar {
			padding: 0 16px;
		}
		.close {
			margin-top: 12px;
		}
	}
	@media (max-width: 900px) {
		.detail {
			grid-template-columns: 1fr;
		}
		.cover-stage,
		.video {
			max-height: 420px;
		}
	}
	.skel-crumb {
		width: 40%;
		height: 22px;
		margin: 4px 0 28px;
	}
	.skel-player,
	.skel-chapters {
		display: grid;
		gap: 14px;
		align-content: start;
	}
	.skel-art {
		aspect-ratio: 1;
		border-radius: 12px;
	}
	.skel-line {
		height: 14px;
		border-radius: 999px;
	}
	.skel-line.short {
		width: 55%;
	}
	.skel-bar {
		height: 6px;
		border-radius: 999px;
		margin-top: 8px;
	}
	.skel-row {
		height: 44px;
		border-radius: 10px;
	}
	.shimmer {
		display: block;
		background: linear-gradient(
			100deg,
			var(--bg-sunken) 30%,
			color-mix(in srgb, var(--bg-sunken) 70%, var(--fg) 8%) 50%,
			var(--bg-sunken) 70%
		);
		background-size: 300% 100%;
		animation: shimmer 1.4s ease-in-out infinite;
	}
	@keyframes shimmer {
		from {
			background-position: 100% 0;
		}
		to {
			background-position: 0 0;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.shimmer {
			animation: none;
		}
	}
</style>
