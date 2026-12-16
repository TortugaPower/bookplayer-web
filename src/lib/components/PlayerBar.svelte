<script lang="ts">
	import { openUpgrade } from '$lib/state/upgrade.svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Icon from './Icon.svelte';
	import Artwork from './Artwork.svelte';
	import Sheet from './Sheet.svelte';
	import ChaptersSheet from './ChaptersSheet.svelte';
	import BookmarksSheet from './BookmarksSheet.svelte';
	import SleepSheet from './SleepSheet.svelte';
	import SpeedSheet from './SpeedSheet.svelte';
	import PlayerControls from './PlayerControls.svelte';
	import LoadingWave from './LoadingWave.svelte';
	import PlayerSettings from './PlayerSettings.svelte';
	import { player, playerView } from '$lib/state/player.svelte';
	import { settings } from '$lib/state/settings.svelte';
	import { video } from '$lib/state/video.svelte';
	import { formatDuration } from '$lib/core/time';
	import { addBookmark } from '$lib/core/library/bookmarks';
	import { relinkFile } from '$lib/core/library/relink';
	import { toast } from './toast.svelte';
	import { m } from '$lib/paraglide/messages';
	import { nowPlaying, nowPlayingClick } from '$lib/state/now-playing.svelte';
	import { showIntegrations } from '$lib/state/integrations.svelte';
	import AddServerSheet from './AddServerSheet.svelte';
	import { savedServerFor } from '$lib/core/integrations/server-sync';
	import type { SavedServer } from '$lib/core/api/integrations';
	import type { ServerKind } from '$lib/core/integrations/media-servers';
	import type { LibraryItem } from '$lib/core/types';
	import { MediaQuery } from 'svelte/reactivity';

	const s = $derived(playerView.s);
	// The book detail page hosts its own controls, and the sign-in page has no
	// room for a player; the bar hides on both.
	const onDetail = $derived(nowPlaying.open || page.url.pathname === '/login');

	let showChapters = $state(false);
	let showBookmarks = $state(false);
	let showSleep = $state(false);
	let showSpeed = $state(false);
	let showSettings = $state(false);
	// A playback problem opens the dialog; closing it clears the report.
	let problemOpen = $derived(s.problem !== null);
	let relinkInput = $state<HTMLInputElement>();
	let relinking = $state(false);

	const problemKind = $derived<ServerKind>(
		s.problem?.detail === 'audiobookshelf' ? 'audiobookshelf' : 'jellyfin'
	);
	// A missing server the account has saved: sign in to it right here, with
	// only the password, instead of going through Media Servers.
	let savedForProblem = $state<SavedServer | null>(null);
	// Keyed on the missing server only: the player state changes several times
	// a second while another book plays, and each lookup reads the account.
	const missingHost = $derived(
		s.problem?.reason === 'server_missing' && s.problem.hostId
			? `${problemKind}|${s.problem.hostId}`
			: null
	);
	$effect(() => {
		const key = missingHost;
		savedForProblem = null;
		if (!key) return;
		const bar = key.indexOf('|');
		let live = true;
		void savedServerFor(key.slice(bar + 1), key.slice(0, bar)).then((x) => {
			if (live) savedForProblem = x;
		});
		return () => {
			live = false;
		};
	});
	let signInOpen = $state(false);
	let signInServer = $state<SavedServer | null>(null);
	let signInKind = $state<ServerKind>('jellyfin');
	let signInItem: LibraryItem | null = null;
	/** What was loaded when the sign-in started: the book plays only if nothing replaced it. */
	let loadedAtSignIn: string | null = null;

	function signInToSaved(saved: SavedServer) {
		signInServer = saved;
		signInKind = problemKind;
		signInItem = s.problem?.item ?? null;
		loadedAtSignIn = s.item?.uuid ?? null;
		player.clearProblem();
		signInOpen = true;
	}

	const serverHost = (url: string) => {
		try {
			return new URL(url).host;
		} catch {
			return url;
		}
	};

	const problemText = $derived.by(() => {
		const p = s.problem;
		if (!p) return '';
		switch (p.reason) {
			case 'missing':
				return m.player_problem_missing();
			case 'server_missing':
				if (savedForProblem)
					return m.player_problem_server_sign_in({
						server: p.detail === 'audiobookshelf' ? 'Audiobookshelf' : 'Jellyfin',
						host: serverHost(savedForProblem.url)
					});
				return m.player_problem_server_missing({
					server: p.detail === 'audiobookshelf' ? 'Audiobookshelf' : 'Jellyfin'
				});
			case 'refused':
				return m.player_problem_refused({ status: p.detail ?? '?' });
			case 'unreachable':
				return m.player_problem_unreachable({ host: p.detail ?? '' });
			case 'unsupported':
				return p.file.hasLocalFile
					? m.player_problem_unsupported()
					: m.player_problem_remote_unsupported();
			default:
				return m.player_problem_playback();
		}
	});

	async function relink(files: FileList | null) {
		const file = files?.[0];
		const problem = s.problem;
		if (!file || !problem) return;
		relinking = true;
		try {
			const updated = await relinkFile(problem.file, file);
			player.clearProblem();
			// Inside a bound book, play the book; otherwise the file is the book.
			const target = problem.item.uuid === updated.uuid ? updated : problem.item;
			await player.load(target, { autoplay: true });
		} catch (err) {
			toast.show(
				err instanceof Error && err.message === 'NOT_AUDIO'
					? m.player_problem_wrong_type()
					: m.common_error({ message: String(err) }),
				'error'
			);
		} finally {
			relinking = false;
		}
	}

	const speedLabel = $derived(
		`${s.speed.toFixed(s.speed * 10 === Math.round(s.speed * 10) ? 1 : 2)}x`
	);
	const errorText = $derived(
		s.storageFull
			? m.player_error_storage()
			: s.error === 'unsupported'
				? m.player_error_unsupported()
				: s.error === 'tier'
					? m.player_error_tier()
					: s.error === 'empty'
						? m.player_error_empty()
						: s.error === 'notHereYet'
							? m.player_error_not_here_yet()
							: s.error
								? m.player_error_playback()
								: null
	);

	async function bookmark() {
		if (!s.item) return;
		const b = await addBookmark(s.item, s.position);
		toast.show(b ? m.player_bookmark_added() : m.player_bookmark_exists());
	}

	// On a phone the bar stacks and grows past the 112px default: the page's
	// bottom padding and the toasts above it follow its real height. Wider, the
	// bar is sized by that variable, so it keeps the default from app.css.
	let barHeight = $state(0);
	// Same breakpoint as the phone styles below.
	const phone = new MediaQuery('max-width: 760px');
	const chapter = $derived(playerView.currentChapter);
	$effect(() => {
		if (!phone.current || !barHeight) return;
		const root = document.documentElement.style;
		root.setProperty('--player-height', `${barHeight}px`);
		return () => root.removeProperty('--player-height');
	});

	function onKey(e: KeyboardEvent) {
		const target = e.target as HTMLElement;
		if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
			return;
		if (e.key === ' ' || e.key === 'k') {
			e.preventDefault();
			void player.toggle();
		} else if (e.key === 'ArrowLeft' || e.key === 'j') {
			e.preventDefault();
			void player.rewind();
		} else if (e.key === 'ArrowRight' || e.key === 'l') {
			e.preventDefault();
			void player.forward();
		}
	}
</script>

<svelte:window onkeydown={onKey} />

{#if s.item}
	{#if !onDetail}
		<div class="bar" role="region" aria-label={m.app_name()} bind:offsetHeight={barHeight}>
			<a
				class="left"
				href={resolve('/book/[uuid]', { uuid: s.item.uuid })}
				onclick={(e) => s.item && nowPlayingClick(e, s.item.uuid)}
				aria-label={m.detail_open()}
			>
				<span class="cover">
					<Artwork item={s.item} size={phone.current ? 48 : 80} />
					{#if s.loading}<LoadingWave bars={5} compact />{/if}
				</span>
				<div class="info">
					<div class="title">{s.item.title}</div>
					<div class="sub">
						{phone.current ? (chapter?.title ?? s.item.author ?? '') : (s.item.author ?? '')}
					</div>
				</div>
			</a>

			<div class="center">
				<PlayerControls size="bar" />
				<div class="visually-hidden" aria-live="polite">
					{s.playing ? m.player_play() : m.player_pause()}
				</div>
				<!-- Always there, so the change is announced; only for a book being loaded
				     to play, not each resume or buffering stall. -->
				<div class="visually-hidden" role="status">
					{s.loading && s.pendingPlay ? m.player_loading() : ''}
				</div>
			</div>

			<div class="right">
				<button
					type="button"
					class="tool text"
					onclick={() => (showSpeed = true)}
					aria-label={m.player_speed()}
				>
					{speedLabel}
				</button>
				<button
					type="button"
					class="tool sleep"
					class:active={s.sleep.kind !== 'off'}
					onclick={() => (showSleep = true)}
					aria-label={m.player_sleep()}
				>
					<Icon name="sleep" size={24} />
					{#if s.sleep.kind === 'countdown' && s.sleepRemaining !== null}
						<span class="count">{formatDuration(s.sleepRemaining)}</span>
					{:else if s.sleep.kind === 'chapter'}
						<span class="count">{m.player_end_of_chapter()}</span>
					{/if}
				</button>
				{#if s.isVideo}
					<button
						type="button"
						class="tool"
						class:active={video.visible || video.pip}
						onclick={() => (video.pip ? video.exitPip() : (video.visible = !video.visible))}
						aria-label={video.visible ? m.video_hide() : m.video_show()}
						aria-pressed={video.visible}
					>
						<Icon name={video.pip ? 'pip' : 'film'} size={24} />
					</button>
				{/if}
				<button type="button" class="tool" onclick={bookmark} aria-label={m.player_add_bookmark()}>
					<Icon name="bookmarkOutline" size={24} />
				</button>
				<button
					type="button"
					class="tool"
					onclick={() =>
						settings.value.list_button_opens === 'Bookmarks'
							? (showBookmarks = true)
							: (showChapters = true)}
					aria-label={settings.value.list_button_opens === 'Bookmarks'
						? m.player_bookmarks()
						: m.player_chapters()}
				>
					<Icon name="list" size={24} />
				</button>
				<button
					type="button"
					class="tool"
					onclick={() => (showSettings = true)}
					aria-label={m.settings_player_controls()}
				>
					<Icon name="tune" size={24} />
				</button>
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
		</div>
	{/if}
	{#if errorText}
		<div class="error" class:detail={onDetail} role="alert">
			<span>{errorText}</span>
			{#if s.error === 'tier' && !s.storageFull}
				<button type="button" class="see-plans" onclick={() => openUpgrade('cloud')}
					>{m.upgrade_see_plans()}</button
				>
			{/if}
		</div>
	{/if}

	<Sheet bind:open={showChapters} title={m.player_chapters()}>
		<ChaptersSheet
			onselect={() => (showChapters = false)}
			onbookmarks={() => {
				showChapters = false;
				showBookmarks = true;
			}}
		/>
	</Sheet>
	<Sheet bind:open={showBookmarks} title={m.player_bookmarks()}>
		<BookmarksSheet
			open={showBookmarks}
			onselect={() => (showBookmarks = false)}
			onchapters={() => {
				showBookmarks = false;
				showChapters = true;
			}}
		/>
	</Sheet>
	<Sheet bind:open={showSleep} title={m.player_sleep()}>
		<SleepSheet ondone={() => (showSleep = false)} />
	</Sheet>
	<Sheet bind:open={showSpeed} title={m.player_speed()}>
		<SpeedSheet />
	</Sheet>
	<Sheet bind:open={showSettings} title={m.settings_player_controls()}>
		<PlayerSettings compact />
	</Sheet>
{/if}

<!-- Outside the item guard: a book that fails while nothing is loaded still
     explains itself. -->
{#if s.problem}
	<Sheet
		bind:open={problemOpen}
		title={m.player_problem_title({ title: s.problem.file.title })}
		onclose={() => void player.dismissProblem()}
	>
		<p>
			{problemText}
			{#if s.problem.skipped}{m.player_problem_skipped()}{/if}
		</p>
		{#if s.problem.reason !== 'unsupported' && s.problem.reason !== 'server_missing'}
			<p class="muted">
				{m.player_problem_add_hint({
					name: s.problem.file.originalFileName ?? s.problem.file.title
				})}
			</p>
		{/if}
		<div class="problem-actions">
			<button type="button" class="btn" onclick={() => void player.dismissProblem()}
				>{m.common_dismiss()}</button
			>
			{#if s.problem.reason === 'server_missing' && savedForProblem}
				{@const saved = savedForProblem}
				<button type="button" class="btn primary" onclick={() => signInToSaved(saved)}
					>{m.player_problem_sign_in()}</button
				>
			{:else if s.problem.reason === 'server_missing'}
				<a
					class="btn primary"
					href={resolve('/integrations')}
					onclick={() => {
						showIntegrations(
							s.problem?.detail === 'audiobookshelf' ? 'audiobookshelf' : 'jellyfin'
						);
						player.clearProblem();
					}}>{m.player_problem_connect()}</a
				>
			{:else if s.problem.reason !== 'unsupported'}
				<button
					type="button"
					class="btn primary"
					onclick={() => relinkInput?.click()}
					disabled={relinking}>{m.player_problem_add()}</button
				>
				<input
					bind:this={relinkInput}
					type="file"
					accept="audio/*,.m4b,.m4a,.mp3,.aac,.ogg,.opus,.flac,.wav,.mp4,.m4v,.mov,.mkv,.webm"
					hidden
					onchange={(e) => relink((e.target as HTMLInputElement).files)}
				/>
			{/if}
		</div>
	</Sheet>
{/if}

<!-- Signing in to a saved server from the problem above: only the password,
     then the book plays. -->
<AddServerSheet
	bind:open={signInOpen}
	kind={signInKind}
	restoreServer={signInServer}
	onsigningin={() => player.allowPlayLater()}
	onsaved={() => {
		const item = signInItem;
		signInItem = null;
		if (item && (s.item?.uuid ?? null) === loadedAtSignIn)
			void player.load(item, { autoplay: true });
	}}
/>

<style>
	.bar {
		position: fixed;
		left: 0;
		right: 0;
		bottom: 0;
		height: var(--player-height);
		background: var(--bg-elev);
		box-shadow: 0 -2px 12px rgba(0, 0, 0, 0.08);
		display: grid;
		/* Equal side columns keep the transport at the true center of the bar. */
		grid-template-columns: minmax(0, 1fr) minmax(280px, min(900px, 52%)) minmax(0, 1fr);
		align-items: center;
		gap: 24px;
		padding: 0 24px;
		z-index: 20;
	}
	.cover {
		position: relative;
		flex: none;
		display: flex;
		border-radius: 8px;
		overflow: hidden;
	}
	.left {
		display: flex;
		align-items: center;
		gap: 16px;
		min-width: 0;
		text-decoration: none;
		border-radius: 10px;
	}
	.left :global(.art) {
		border-radius: 10px;
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.15);
	}
	.info {
		min-width: 0;
		display: grid;
		gap: 2px;
	}
	.title,
	.sub {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.title {
		font: var(--text-h3);
		letter-spacing: var(--tracking-tight);
	}
	.sub {
		font: var(--text-paragraph-2);
		color: var(--secondary);
	}
	.center {
		display: grid;
		gap: 2px;
	}
	.right {
		display: flex;
		justify-content: flex-end;
		align-items: center;
		gap: 2px;
		min-width: 0;
	}
	.tool {
		min-width: 38px;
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
	.tool:hover {
		color: var(--primary);
	}
	.tool.text {
		font: var(--text-h4);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.sleep.active,
	.sleep.active:hover,
	.tool.active {
		color: var(--accent);
		background: var(--accent-soft);
	}
	.count {
		font: var(--text-h4);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.volume {
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--secondary);
		margin-left: 6px;
		min-width: 0;
	}
	/* Gives up width first when the side column is tight (a video adds a button). */
	.volume input {
		flex: 0 1 72px;
		min-width: 32px;
	}
	.problem-actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 16px;
	}
	.error {
		position: fixed;
		left: 50%;
		transform: translateX(-50%);
		bottom: calc(var(--player-height) + 8px);
		background: var(--danger);
		color: #fff;
		padding: 8px 14px;
		border-radius: 999px;
		font-size: 13px;
		z-index: 21;
		display: flex;
		align-items: center;
		gap: 12px;
	}
	.see-plans {
		flex: none;
		border: 0;
		border-radius: 999px;
		padding: 4px 12px;
		background: #fff;
		color: var(--danger);
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}
	/* Over the now playing panel, where the bar is hidden: above the panel and
	   near the bottom, or under the top bar when a video fills the screen. */
	.error.detail {
		bottom: 24px;
		z-index: 51;
	}
	:global(html[data-video-view]) .error.detail {
		top: 76px;
		bottom: auto;
	}
	/* Below this the side column is narrower than the tools plus the slider. */
	@media (max-width: 1360px) {
		.volume {
			display: none;
		}
	}
	/* On a phone the bar stacks into rows and keeps every control, packed
	   tight: a small cover beside the title, with the chapter under the title
	   instead of on its own line, then the transport, the seek bar and the tools. */
	@media (max-width: 760px) {
		.bar {
			grid-template-columns: minmax(0, 1fr);
			height: auto;
			padding: 8px 16px;
			gap: 4px;
		}
		.left {
			gap: 12px;
		}
		.title {
			font: var(--text-h4);
		}
		.center :global(.chapter) {
			display: none;
		}
		.center :global(.seek) {
			margin-top: 0;
		}
		.right {
			justify-content: space-between;
		}
		.tool {
			height: 36px;
		}
	}
</style>
