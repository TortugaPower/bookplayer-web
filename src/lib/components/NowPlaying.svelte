<script lang="ts">
	import { cubicOut } from 'svelte/easing';
	import Artwork from '$lib/components/Artwork.svelte';
	import { authorLine } from '$lib/components/author-line';
	import VideoSurface from '$lib/components/VideoSurface.svelte';
	import { video } from '$lib/state/video.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import PlayerControls from '$lib/components/PlayerControls.svelte';
	import LoadingWave from '$lib/components/LoadingWave.svelte';
	import Sheet from '$lib/components/Sheet.svelte';
	import BookmarksSheet from '$lib/components/BookmarksSheet.svelte';
	import SleepSheet from '$lib/components/SleepSheet.svelte';
	import SpeedSheet from '$lib/components/SpeedSheet.svelte';
	import PlayerSettings from '$lib/components/PlayerSettings.svelte';
	import { player, playerView } from '$lib/state/player.svelte';
	import * as repo from '$lib/core/library/repository';
	import { ItemType, type LibraryItem } from '$lib/core/types';
	import { formatDuration } from '$lib/core/time';
	import { addBookmark, deleteBookmark } from '$lib/core/library/bookmarks';
	import { pullBookmarks } from '$lib/core/sync/engine';
	import { settings } from '$lib/state/settings.svelte';
	import type { Bookmark } from '$lib/core/types';
	import { toast } from '$lib/components/toast.svelte';
	import { m } from '$lib/paraglide/messages';
	import { followNowPlaying } from '$lib/state/now-playing.svelte';

	/**
	 * The book page as a full-window panel that slides up over whatever page is
	 * open, like Apple Music's now playing. The X, Escape or Back closes it.
	 * A video plays across the whole panel instead of in the card.
	 */
	let { uuid, onclose }: { uuid: string; onclose: (book: LibraryItem | null) => void } = $props();
	let closeButton = $state<HTMLButtonElement>();
	let book = $state<LibraryItem | null>(null);
	let showSleep = $state(false);
	let showSpeed = $state(false);
	let showSettings = $state(false);
	let showBookmarks = $state(false);

	const s = $derived(playerView.s);
	const speedLabel = $derived(
		`${s.speed.toFixed(s.speed * 10 === Math.round(s.speed * 10) ? 1 : 2)}x`
	);
	const isLoaded = $derived(s.item?.uuid === uuid);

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

	// The side card lists chapters or bookmarks: it opens on the one the
	// "List shows" setting names, follows that setting when it changes (the
	// panel's own Player Controls sheet), and its toggle switches between them.
	// Derived from the one field, so a change to any other setting (volume, speed)
	// leaves the toggle where it was.
	const listSetting = $derived(settings.value.list_button_opens);
	let listView = $derived<'chapters' | 'bookmarks'>(
		listSetting === 'Bookmarks' ? 'bookmarks' : 'chapters'
	);
	async function removeBookmark(b: Bookmark) {
		if (!book) return;
		try {
			await deleteBookmark(book, b);
		} catch (err) {
			toast.show(
				m.common_error({ message: err instanceof Error ? err.message : String(err) }),
				'error'
			);
		}
	}
	let bookmarks = $state<Bookmark[]>([]);
	// Bookmarks made on other devices, while the list is on screen.
	$effect(() => {
		if (listView === 'bookmarks') void pullBookmarks(uuid);
	});
	$effect(() => {
		const id = uuid;
		let cancelled = false;
		const load = () =>
			repo.bookmarksOf(id).then((rows) => {
				if (!cancelled) bookmarks = rows;
			});
		void load();
		const off = repo.onLibraryChange(() => void load());
		return () => {
			cancelled = true;
			off();
		};
	});
	/** The chapter a bookmark falls in, to name one that has no note. */
	function chapterAt(time: number): string {
		const chapters = s.timeline?.chapters ?? [];
		let name = '';
		for (const ch of chapters) if (ch.start <= time) name = ch.title;
		return name;
	}

	async function bookmark() {
		if (!s.item) return;
		const b = await addBookmark(s.item, s.position);
		toast.show(b ? m.player_bookmark_added() : m.player_bookmark_exists());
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

	// A video fills the whole panel, with the controls floating over it. They
	// fade out after a few seconds without the mouse moving, unless the pointer
	// is on them or it's paused. Fullscreen turns this same view into the
	// browser's fullscreen.
	const immersive = $derived(isLoaded && s.isVideo);
	let root = $state<HTMLDivElement>();
	let fullscreen = $state(false);
	let chrome = $state(true);
	let overChrome = false;
	let idleTimer: ReturnType<typeof setTimeout> | undefined;
	// Never, at first: 0 would be page load, so an Escape in the first half second did nothing.
	let fullscreenLeftAt = -Infinity;
	const IDLE_MS = 2500;
	// iPhone has no element fullscreen; the panel already fills the window there.
	const canFullscreen = typeof document !== 'undefined' && document.fullscreenEnabled;

	function wake() {
		chrome = true;
		clearTimeout(idleTimer);
		idleTimer = setTimeout(() => {
			if (!overChrome && playerView.s.playing) chrome = false;
		}, IDLE_MS);
	}

	function chromeEnter() {
		overChrome = true;
	}
	function chromeLeave() {
		overChrome = false;
		wake();
	}

	async function toggleFullscreen() {
		if (document.fullscreenElement) await exitFullscreen();
		else await root?.requestFullscreen().catch(() => undefined);
	}

	async function exitFullscreen() {
		if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
	}

	function popOut() {
		video.visible = true;
		close();
	}

	// Follows the browser, which also leaves fullscreen on its own (Escape, system menu).
	$effect(() => {
		const sync = () => {
			fullscreen = !!root && document.fullscreenElement === root;
			if (!fullscreen) fullscreenLeftAt = performance.now();
		};
		document.addEventListener('fullscreenchange', sync);
		return () => {
			document.removeEventListener('fullscreenchange', sync);
			clearTimeout(idleTimer);
			if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
		};
	});

	// Playback moving on to audio leaves fullscreen; the panel shows the card.
	$effect(() => {
		if (fullscreen && !immersive) void exitFullscreen();
	});

	// Tells page-wide layers (toasts) that the video's controls own the bottom.
	$effect(() => {
		if (!immersive) return;
		document.documentElement.dataset.videoView = '';
		return () => {
			delete document.documentElement.dataset.videoView;
		};
	});

	// Pausing keeps the controls up; playing again starts the idle countdown.
	// A derived boolean, so the many position updates while playing don't count.
	const playing = $derived(s.playing);
	$effect(() => {
		void playing;
		if (immersive) wake();
	});

	// Escape leaves fullscreen first, then closes the panel, unless a popup has it.
	function onKey(e: KeyboardEvent) {
		if (immersive) wake();
		if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
		if (document.fullscreenElement) return void exitFullscreen();
		// The browser may already have used this Escape to leave fullscreen.
		if (performance.now() - fullscreenLeftAt < 500) return;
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
	bind:this={root}
	transition:slideUp|global
>
	{#if book && immersive}
		<div
			class="fs"
			class:idle={!chrome}
			role="presentation"
			onpointermove={wake}
			onpointerdown={wake}
		>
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
				<!-- Clicking the picture plays or pauses, like any video player. A mouse
				     shortcut only: the controls carry the real button. -->
				<div class="fs-hit" aria-hidden="true" onclick={() => player.toggle()}></div>
			{/if}
			<div
				class="fs-top fs-chrome"
				role="presentation"
				onpointerenter={chromeEnter}
				onpointerleave={chromeLeave}
			>
				<div class="fs-meta">
					<div class="fs-title">{book.title}</div>
					{#if playerView.currentChapter && (s.timeline?.chapters.length ?? 0) > 1}
						<div class="fs-sub">{playerView.currentChapter.title}</div>
					{:else if authorLine(book)}
						<div class="fs-sub">{authorLine(book)}</div>
					{/if}
				</div>
				<div class="fs-actions">
					<button
						type="button"
						class="vtool"
						onclick={bookmark}
						aria-label={m.player_add_bookmark()}><Icon name="bookmarkOutline" size={22} /></button
					>
					<button
						type="button"
						class="vtool"
						onclick={() => (showBookmarks = true)}
						aria-label={m.player_bookmarks()}><Icon name="list" size={22} /></button
					>
					{#if video.supported}
						<button
							type="button"
							class="vtool"
							onclick={() => video.enterPip()}
							aria-label={m.video_pip()}><Icon name="pip" size={22} /></button
						>
					{/if}
					<button type="button" class="vtool" onclick={popOut} aria-label={m.video_pop_out()}
						><Icon name="expand" size={22} /></button
					>
					{#if canFullscreen}
						<button
							type="button"
							class="vtool"
							onclick={toggleFullscreen}
							aria-label={fullscreen ? m.video_exit_fullscreen() : m.video_fullscreen()}
							><Icon name={fullscreen ? 'collapse' : 'fullscreen'} size={22} /></button
						>
					{/if}
					<button
						bind:this={closeButton}
						type="button"
						class="vtool"
						onclick={close}
						aria-label={m.common_close()}><Icon name="close" size={22} /></button
					>
				</div>
			</div>
			<div
				class="fs-footer fs-chrome"
				role="presentation"
				onpointerenter={chromeEnter}
				onpointerleave={chromeLeave}
			>
				<!-- The library's bottom bar, slimmed down: the title is up top. -->
				<div class="fs-left">
					<button
						type="button"
						class="ftool text"
						onclick={() => (showSpeed = true)}
						aria-label={m.player_speed()}>{speedLabel}</button
					>
					<button
						type="button"
						class="ftool"
						class:active={s.sleep.kind !== 'off'}
						onclick={() => (showSleep = true)}
						aria-label={m.player_sleep()}
					>
						<Icon name="sleep" size={22} />
						{#if s.sleep.kind === 'countdown' && s.sleepRemaining !== null}
							<span class="count">{formatDuration(s.sleepRemaining)}</span>
						{/if}
					</button>
					<button
						type="button"
						class="ftool"
						onclick={() => (showSettings = true)}
						aria-label={m.settings_player_controls()}><Icon name="tune" size={22} /></button
					>
				</div>
				<div class="fs-center"><PlayerControls size="bar" /></div>
				<label class="fs-right volume">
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
		</div>
	{:else}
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
				<h2 class="page-title" title={book.title}>{book.title}</h2>

				<div class="detail">
					<section class="card player">
						<!-- Full-width stage: a blurred, stretched copy of the artwork behind the real cover. -->
						<div class="cover-stage">
							<div class="cover-blur" aria-hidden="true"><Artwork item={book} fill /></div>
							<div class="cover">
								<Artwork item={book} fill />
								{#if playerView.s.loading && playerView.s.item?.uuid === book.uuid}
									<LoadingWave />
								{/if}
							</div>
						</div>
						<div class="titles">
							<h1 title={book.title}>{book.title}</h1>
							<p class="muted" title={authorLine(book) || undefined}>{authorLine(book)}</p>
						</div>
						<!-- Always there, so the card never changes shape; dimmed and out of
						     reach for the moment the book takes to load. -->
						<div class="transport" class:pending={!isLoaded} inert={!isLoaded}>
							<PlayerControls size="large" />
						</div>
						{@render tools()}
					</section>

					<section class="card chapters">
						<div class="chapters-head">
							<h2>{listView === 'chapters' ? m.detail_chapters() : m.player_bookmarks()}</h2>
							<div class="chips" role="group" aria-label={m.settings_list_button()}>
								<button
									type="button"
									class="btn chip"
									aria-pressed={listView === 'chapters'}
									onclick={() => (listView = 'chapters')}>{m.player_chapters()}</button
								>
								<button
									type="button"
									class="btn chip"
									aria-pressed={listView === 'bookmarks'}
									onclick={() => (listView = 'bookmarks')}>{m.player_bookmarks()}</button
								>
							</div>
						</div>
						{#if listView === 'bookmarks'}
							{#if bookmarks.length === 0}
								<p class="empty muted">{m.bookmarks_empty()}</p>
							{:else}
								<ol>
									{#each bookmarks as b (b.id)}
										<li class="mark">
											<button
												type="button"
												disabled={!isLoaded}
												onclick={() => player.seek(b.time)}
											>
												<span class="num"><Icon name="bookmarkOutline" size={20} /></span>
												<span class="name">{b.note || chapterAt(b.time) || book.title}</span>
												<span class="dur muted">{formatDuration(b.time)}</span>
											</button>
											<button
												type="button"
												class="remove"
												onclick={() => removeBookmark(b)}
												aria-label={m.bookmarks_delete()}><Icon name="close" size={18} /></button
											>
										</li>
									{/each}
								</ol>
							{/if}
						{:else}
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
											<span class="name clamp" title={ch.title}>{ch.title}</span>
											<span class="dur muted"
												>{m.detail_duration({ duration: formatDuration(ch.duration) })}</span
											>
										</button>
									</li>
								{/each}
							</ol>
						{/if}
					</section>
				</div>
			{:else}
				<!-- Shaped like the page: title, player card, chapter list. -->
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
	{/if}
	<Sheet bind:open={showSleep} title={m.player_sleep()}
		><SleepSheet ondone={() => (showSleep = false)} /></Sheet
	>
	<Sheet bind:open={showSpeed} title={m.player_speed()}><SpeedSheet /></Sheet>
	<Sheet bind:open={showSettings} title={m.settings_player_controls()}
		><PlayerSettings compact /></Sheet
	>
	<Sheet bind:open={showBookmarks} title={m.player_bookmarks()}>
		<BookmarksSheet
			open={showBookmarks}
			onselect={() => (showBookmarks = false)}
			onchapters={() => (showBookmarks = false)}
		/>
	</Sheet>
</div>

{#snippet tools()}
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
			<button
				type="button"
				class="square"
				onclick={bookmark}
				disabled={!isLoaded}
				aria-label={m.player_add_bookmark()}><Icon name="bookmarkOutline" size={22} /></button
			>
			<button
				type="button"
				class="square"
				onclick={() => (showBookmarks = true)}
				aria-label={m.player_bookmarks()}><Icon name="list" size={22} /></button
			>
			<button
				type="button"
				class="square"
				onclick={() => (showSettings = true)}
				aria-label={m.settings_player_controls()}><Icon name="tune" size={22} /></button
			>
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
{/snippet}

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
	/* Centered on the 40px title line: content padding + 20px - half of 44px. */
	.close {
		margin-top: 26px;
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
	/* Same size as the library and server page titles; one line, clear of the X. */
	.page-title {
		font: var(--text-h2);
		letter-spacing: var(--tracking-tight);
		line-height: var(--control-h);
		margin: 0 0 24px;
		padding-right: 56px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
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
		   fold: 460px is the rest of the panel (page title, titles, controls, padding). */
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
	/* No artwork: one placeholder across the whole stage, not a blurred copy of it
	   behind a square one. */
	.cover-stage:has(:global(.art-placeholder)) .cover-blur {
		display: none;
	}
	.cover-stage:has(:global(.art-placeholder)) .cover {
		left: 0;
		transform: none;
		width: 100%;
		aspect-ratio: auto;
		box-shadow: none;
	}
	.cover :global(.art) {
		width: 100% !important;
		height: 100% !important;
		border-radius: 0;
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
	/* A video: the picture on black filling the panel, the controls floating over it. */
	.fs {
		position: fixed;
		inset: 0;
		z-index: 2;
		background: #000;
	}
	.fs.idle {
		cursor: none;
	}
	.fs-hit {
		position: absolute;
		inset: 0;
		background: transparent;
		cursor: inherit;
	}
	.fs-chrome {
		position: absolute;
		transition:
			opacity 0.25s,
			transform 0.25s;
	}
	.fs.idle .fs-chrome {
		opacity: 0;
		pointer-events: none;
	}
	.fs-top {
		left: 0;
		right: 0;
		top: 0;
		padding: 20px 24px 48px 32px;
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 16px;
		color: #fff;
		background: linear-gradient(rgba(0, 0, 0, 0.6), rgba(0, 0, 0, 0));
	}
	.fs.idle .fs-top {
		transform: translateY(-8px);
	}
	.fs-meta {
		min-width: 0;
		padding-top: 4px;
	}
	.fs-title,
	.fs-sub {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.fs-title {
		font: var(--text-h4);
	}
	.fs-sub {
		font: var(--text-paragraph-2);
		color: #c7c7cc;
	}
	.fs-actions {
		display: flex;
		gap: 4px;
		flex: none;
	}
	.fs-top .vtool {
		width: 44px;
		height: 44px;
		flex: none;
	}
	/* The bottom bar's layout on a frosted strip of its own, so the theme
	   colors stay readable over any picture. Equal side columns keep the
	   transport centered. */
	.fs-footer {
		left: 50%;
		bottom: 20px;
		width: min(1000px, calc(100% - 32px));
		transform: translateX(-50%);
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(280px, 520px) minmax(0, 1fr);
		grid-template-areas: 'left center right';
		align-items: center;
		gap: 20px;
		padding: 8px 20px 6px;
		border-radius: 18px;
		color: var(--fg);
		background: color-mix(in srgb, var(--bg-elev) 82%, transparent);
		-webkit-backdrop-filter: blur(24px) saturate(1.6);
		backdrop-filter: blur(24px) saturate(1.6);
		box-shadow: 0 16px 48px rgba(0, 0, 0, 0.45);
	}
	.fs.idle .fs-footer {
		transform: translate(-50%, 8px);
	}
	.fs-left {
		grid-area: left;
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.fs-center {
		grid-area: center;
		display: grid;
		gap: 2px;
		min-width: 0;
	}
	/* The top bar already names the book and its chapter. */
	.fs-center :global(.chapter) {
		display: none;
	}
	.fs-right {
		grid-area: right;
		justify-self: end;
	}
	.ftool {
		min-width: 40px;
		height: 40px;
		border-radius: 999px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		padding: 0 6px;
		color: var(--secondary);
		transition: color 0.12s;
	}
	.ftool:hover {
		color: var(--primary);
	}
	.ftool.text {
		font: var(--text-h4);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.ftool.active,
	.ftool.active:hover {
		color: var(--accent);
		background: var(--accent-soft);
	}
	.ftool .count {
		font: var(--text-paragraph-2);
		font-variant-numeric: tabular-nums;
	}
	.fs .pip-placeholder {
		position: absolute;
		inset: 0;
	}
	@media (max-width: 600px) {
		.fs-top {
			padding: 12px 12px 40px 16px;
		}
		.fs-actions {
			gap: 0;
		}
		.fs-top .vtool {
			width: 40px;
			height: 40px;
		}
		/* Transport on its own row, the tools under it. */
		.fs-footer {
			bottom: 16px;
			grid-template-columns: minmax(0, 1fr) auto;
			grid-template-areas: 'center center' 'left right';
			gap: 4px 12px;
			padding: 8px 14px 8px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.fs-chrome {
			transition: opacity 0.25s;
		}
		.fs.idle .fs-top {
			transform: none;
		}
		.fs.idle .fs-footer {
			transform: translateX(-50%);
		}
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
	/* Always one title line and one author line, so the card keeps its height
	   from book to book. */
	.titles {
		min-width: 0;
	}
	/* Same 14px rhythm as the card, around the buttons and the seek bar. */
	.transport {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 14px;
	}
	.transport.pending {
		opacity: 0.4;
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
	/* Shrinks to 40px on a narrow phone so the five fit the card, staying square. */
	.square {
		flex: 0 1 56px;
		min-width: 40px;
		width: 56px;
		aspect-ratio: 1;
		align-self: center;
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
		gap: clamp(6px, 3vw, 12px);
		min-width: 0;
	}
	.square:disabled {
		opacity: 0.5;
		cursor: default;
	}
	/* Beside the buttons when there's room for a usable slider, else on its
	   own line: shrinking to nothing put it under the last button. */
	.volume {
		flex: 1 1 120px;
		min-width: 0;
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 8px;
		color: var(--fg-muted);
	}
	.volume input {
		flex: 0 1 110px;
		min-width: 48px;
	}
	.volume :global(svg) {
		flex: none;
	}
	.chapters-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 12px;
		margin: 8px 24px 32px;
	}
	.chips {
		display: flex;
		gap: 8px;
	}
	.empty {
		margin: 0 24px 24px;
	}
	/* A bookmark row: the seek button, then a remove button at the end. */
	.mark {
		display: flex;
		align-items: center;
	}
	.mark button:first-child {
		flex: 1;
		min-width: 0;
	}
	.mark button:disabled {
		cursor: default;
	}
	.mark .name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	li button.remove {
		width: auto;
		display: grid;
		place-items: center;
		padding: 0 16px;
		align-self: stretch;
		color: var(--fg-muted);
	}
	li button.remove:hover {
		color: var(--fg);
	}
	.chapters h2 {
		font: var(--text-h1);
		letter-spacing: var(--tracking-tight);
		margin: 0;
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
	/* A long chapter name stops at two lines; hovering shows all of it. */
	.name.clamp {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.current .num,
	.current .name {
		color: var(--accent-2);
		font-weight: 600;
	}
	.dur {
		font-size: 14px;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	@media (max-width: 600px) {
		.content {
			padding: 16px;
		}
		.bar {
			padding: 0 16px;
		}
		.close {
			margin-top: 14px;
		}
		/* Rows give their padding to the names on a phone. */
		.chapters-head {
			margin: 8px 12px 20px;
		}
		li button {
			grid-template-columns: 28px minmax(0, 1fr) auto;
			gap: 12px;
			padding: 18px 12px;
		}
		li button.remove {
			padding: 0 12px;
		}
		.empty {
			margin: 0 12px 20px;
		}
		/* Four buttons fill the row; the volume takes its own line below. */
		/* The height follows the width (aspect-ratio above). */
		.tools .square {
			width: 48px;
		}
		.tools .left {
			gap: 10px;
		}
		.tools .volume {
			flex: 1 0 100%;
			justify-content: flex-start;
		}
		.tools .volume input {
			flex: 1;
		}
	}
	@media (max-width: 900px) {
		.detail {
			grid-template-columns: 1fr;
		}
		.cover-stage {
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
