<script lang="ts" module>
	export type MenuAt = {
		x: number;
		y: number;
		flipY?: number;
		align: 'start' | 'end';
		opener: HTMLElement | null;
	};
</script>

<script lang="ts">
	import Artwork from './Artwork.svelte';
	import Icon from './Icon.svelte';
	import ServerIcon from './ServerIcon.svelte';
	import { onResourcesChange } from '$lib/core/integrations/external';
	import { streamingLink } from '$lib/core/integrations/media-sync';
	import { ItemType, type ExternalResource, type LibraryItem } from '$lib/core/types';
	import { isVideoFile } from '$lib/core/paths';
	import { formatDuration } from '$lib/core/time';
	import { settings } from '$lib/state/settings.svelte';
	import { player, playerView } from '$lib/state/player.svelte';
	import { m } from '$lib/paraglide/messages';

	let {
		item,
		selectable = false,
		selected = false,
		onopen,
		onoptions,
		ontoggle,
		onplayfolder,
		badge,
		menuOpen
	}: {
		item: LibraryItem;
		selectable?: boolean;
		selected?: boolean;
		onopen: (item: LibraryItem) => void;
		/**
		 * The ⋯ button (a menu under it, `align: 'end'`) or a right-click (a menu
		 * at the pointer). `opener` gets focus back when the menu is dismissed.
		 */
		onoptions: (item: LibraryItem, at: MenuAt) => void;
		ontoggle: (item: LibraryItem) => void;
		/** Play the first book inside a folder without opening it. */
		onplayfolder?: (folder: LibraryItem) => void;
		/** A short status pill under the other badges, e.g. "In library" on a server's book. */
		badge?: string;
		/** Set when ⋯ opens a menu: its open state. The card keeps its hover look while open. */
		menuOpen?: boolean;
	} = $props();

	let mainButton = $state<HTMLButtonElement>();

	// A book not on this device plays from a media server when it has a link to
	// one, else from our cloud. The badge says which, as on iOS: the server's
	// mark rather than the cloud, since the file is on the user's own server. A
	// streamed volume shows it too, until it is downloaded.
	let link = $state<ExternalResource | null>(null);
	$effect(() => {
		const current = item;
		if (current.type === ItemType.FOLDER || current.hasLocalFile) {
			link = null;
			return;
		}
		let live = true;
		const look = () =>
			void streamingLink(current)
				.then((l) => live && (link = l))
				.catch(() => undefined);
		look();
		// Its own links, or its volume's for a volume's book: a batch saving one
		// link per book doesn't make every card read again.
		const off = onResourcesChange(
			(u) => (u === current.uuid || u === current.parentFolderUuid) && look()
		);
		return () => {
			live = false;
			off();
		};
	});
	const offDevice = $derived(item.type === ItemType.BOOK && !item.hasLocalFile);
	const streamsFrom = $derived(
		link && (offDevice || (item.type === ItemType.BOUND && link.syncStatus === 'stream'))
			? link.providerName
			: null
	);
	const serverName = $derived(
		streamsFrom === 'audiobookshelf' ? m.server_audiobookshelf() : m.server_jellyfin()
	);

	// The playing book, or a folder somewhere above it: both show as playing.
	const isCurrent = $derived.by(() => {
		const playing = playerView.s.item;
		if (!playing) return false;
		if (playing.uuid === item.uuid) return true;
		return (
			item.type === ItemType.FOLDER && playing.relativePath.startsWith(item.relativePath + '/')
		);
	});
	const isPlaying = $derived(isCurrent && playerView.wantsPlay);
	const pct = $derived(Math.round(item.percentCompleted * 100));
	const isFolder = $derived(item.type === ItemType.FOLDER);
	const isVideo = $derived(
		item.type === ItemType.BOOK && isVideoFile(item.originalFileName ?? item.relativePath)
	);
	const playable = $derived(!isFolder);
	const subtitle = $derived(
		item.type === ItemType.BOOK
			? (item.author ?? '')
			: item.type === ItemType.BOUND
				? m.library_chapters({ count: item.author ?? '0' })
				: m.library_files({ count: item.author ?? '0' })
	);
	const title = $derived(
		settings.value.show_original_file_name && item.originalFileName
			? item.originalFileName
			: item.title
	);
	const stateLabel = $derived(
		[
			isPlaying ? m.player_play() : '',
			isVideo ? m.video_tag() : '',
			badge ?? '',
			item.isFinished ? m.library_finished() : '',
			streamsFrom
				? m.library_streams_from({ server: serverName })
				: offDevice && item.synced
					? m.library_cloud_only()
					: ''
		]
			.filter(Boolean)
			.join(', ')
	);
	const label = $derived(
		`${title}, ${subtitle}, ${formatDuration(item.duration)}${stateLabel ? ', ' + stateLabel : ''}`
	);

	// A keyboard-opened menu (the menu key, Shift+F10) has no pointer: it opens on the card.
	function contextMenu(e: MouseEvent) {
		e.preventDefault();
		const keyboard = e.button !== 2 && e.clientX === 0 && e.clientY === 0;
		const r = mainButton?.getBoundingClientRect();
		const at = keyboard && r ? { x: r.left + 12, y: r.top + 12 } : { x: e.clientX, y: e.clientY };
		onoptions(item, { ...at, align: 'start', opener: mainButton ?? null });
	}

	function optionsButton(e: MouseEvent & { currentTarget: HTMLButtonElement }) {
		const r = e.currentTarget.getBoundingClientRect();
		onoptions(item, {
			x: r.right,
			y: r.bottom + 6,
			flipY: r.top - 6,
			align: 'end',
			opener: e.currentTarget
		});
	}

	async function action(e: MouseEvent) {
		e.stopPropagation();
		// The current book, or a folder holding it: pause or resume what's playing.
		if (isCurrent) await player.toggle();
		else if (isFolder) onplayfolder?.(item);
		else onopen(item);
	}
</script>

<li
	class="card-item"
	class:playing={isPlaying}
	class:current={isCurrent}
	class:selected
	class:menu-open={menuOpen}
	oncontextmenu={menuOpen === undefined ? undefined : contextMenu}
>
	<button
		bind:this={mainButton}
		type="button"
		class="main"
		onclick={() => (selectable ? ontoggle(item) : onopen(item))}
		aria-label={label}
		aria-pressed={selectable ? selected : undefined}
	>
		<div class="cover">
			<Artwork
				{item}
				fill
				placeholder={item.type === ItemType.BOOK
					? 'note'
					: item.type === ItemType.BOUND
						? 'bound'
						: 'folder'}
			/>
			<!-- Status badges stack down the left edge; the options button owns the right. -->
			<div class="badges">
				{#if selectable}
					<span class="check" class:on={selected} aria-hidden="true">
						{#if selected}<Icon name="check" size={18} />{/if}
					</span>
				{/if}
				{#if isVideo && !selectable}
					<span class="video-tag" aria-hidden="true"
						><Icon name="film" size={13} /> {m.video_tag()}</span
					>
				{/if}
				{#if badge && !selectable}
					<span class="video-tag" aria-hidden="true"><Icon name="check" size={13} /> {badge}</span>
				{/if}
				{#if streamsFrom}
					<span class="cloud" aria-hidden="true"
						><ServerIcon kind={streamsFrom} size={26} bare /></span
					>
				{:else if offDevice && item.synced}
					<span class="cloud" aria-hidden="true"><Icon name="cloud" size={14} /></span>
				{/if}
			</div>
		</div>
		<div class="text">
			<div class="duration">
				{formatDuration(
					item.duration
				)}{#if settings.value.show_progress_percentage && playable && pct > 0}<span class="pct">
						· {pct}%</span
					>{/if}
			</div>
			<div class="title">{title}</div>
			<div class="sub">{subtitle}</div>
		</div>
		{#if playable && (pct > 0 || isCurrent)}
			<span class="bar" aria-hidden="true"><span class="fill" style:width="{pct}%"></span></span>
		{/if}
	</button>

	{#if (playable || onplayfolder) && !selectable}
		<!-- Idle: hidden (the bottom bar shows progress). Hover: play. Current: play/pause. Finished: a check. -->
		<button
			type="button"
			class="fab"
			class:playing={isPlaying}
			class:active={isCurrent}
			class:done={item.isFinished && !isCurrent && !isFolder}
			class:empty={isFolder ? !isCurrent : !item.isFinished && !isCurrent}
			onclick={action}
			aria-label={isPlaying ? m.player_pause() : m.player_play()}
		>
			{#if item.isFinished}
				<span class="ring" aria-hidden="true">
					<svg viewBox="0 0 24 24" class="check-glyph" aria-hidden="true">
						<path d="M5 12.5l4.6 4.6L19 7.6" />
					</svg>
				</span>
			{/if}
			<span class="glyph" aria-hidden="true">
				<Icon name={isPlaying ? 'pause' : 'play'} size={22} />
			</span>
		</button>
	{/if}

	{#if !selectable}
		<button
			type="button"
			class="opts"
			onclick={optionsButton}
			aria-label={m.item_options({ title })}
			aria-haspopup={menuOpen === undefined ? undefined : 'menu'}
			aria-expanded={menuOpen}
		>
			<Icon name="more" size={18} />
		</button>
	{/if}
</li>

<style>
	.card-item {
		/* Round action button: 15% of the card width, as in the design. */
		--fab: clamp(40px, 15cqw, 52px);
		position: relative;
		container-type: inline-size;
		background: var(--bg-elev);
		border-radius: 16px;
		overflow: hidden;
		box-shadow: 0 1px 3px rgba(20, 20, 40, 0.08);
		transition:
			transform 0.12s,
			box-shadow 0.12s;
	}
	.card-item:hover,
	.card-item.menu-open {
		transform: translateY(-2px);
		box-shadow: var(--shadow);
	}
	.selected {
		box-shadow: 0 0 0 2px var(--accent);
	}
	.main {
		width: 100%;
		display: grid;
		grid-template-rows: auto auto;
		text-align: left;
		border-radius: 14px;
	}
	.cover {
		position: relative;
		/* Slightly wider than tall so the card gained width without gaining height. */
		aspect-ratio: 10 / 9;
		background: var(--bg-sunken);
	}
	.badges {
		position: absolute;
		top: 12px;
		left: 12px;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 6px;
		pointer-events: none;
	}
	.check {
		width: 30px;
		height: 30px;
		border-radius: 50%;
		border: 2px solid #fff;
		background: rgba(0, 0, 0, 0.25);
		display: grid;
		place-items: center;
		color: #fff;
	}
	.check.on {
		background: var(--accent);
		border-color: var(--accent);
	}
	.video-tag {
		height: 24px;
		padding: 0 8px;
		border-radius: 999px;
		background: rgba(36, 35, 32, 0.72);
		color: #fff;
		font: var(--text-caption);
		font-weight: 600;
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}
	.cloud {
		width: 26px;
		height: 26px;
		border-radius: 50%;
		background: color-mix(in srgb, var(--bg-elev) 90%, transparent);
		color: var(--secondary);
		display: grid;
		place-items: center;
	}
	.text {
		/* Tight like the design: duration right under the cover, room for a two-line
		   title, and an author line that is always reserved. */
		padding: 16px 22px 24px;
		display: grid;
		gap: 4px;
	}
	.duration {
		font: var(--text-paragraph-2);
		color: var(--secondary);
		font-variant-numeric: tabular-nums;
	}
	.title {
		font: 600 18px/1.3 var(--font);
		letter-spacing: var(--tracking-tight);
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		min-height: calc(18px * 1.3);
	}
	.sub {
		font: var(--text-paragraph-2);
		color: var(--secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		min-height: calc(14px * 1.45);
	}
	@container (max-width: 260px) {
		.text {
			padding: 12px 16px 18px;
		}
		.title {
			font-size: 16px;
			min-height: calc(16px * 1.3);
		}
		.sub,
		.duration {
			font-size: 13px;
		}
	}
	@container (max-width: 200px) {
		.text {
			padding: 10px 12px 14px;
			gap: 2px;
		}
		.title {
			font-size: 14px;
			min-height: calc(14px * 1.3);
		}
		.sub,
		.duration {
			font-size: 12px;
			min-height: calc(12px * 1.4);
		}
	}
	.current .title {
		color: var(--accent-2);
	}
	.current .sub {
		color: var(--system-fill);
	}

	/* Progress strip flush with the card's bottom edge. */
	.bar {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 3px;
		background: var(--tertiary-system-background);
	}
	.fill {
		display: block;
		height: 100%;
		background: var(--accent-2);
	}

	/* Floating action at the cover's bottom-right corner. */
	.fab {
		position: absolute;
		right: 16px;
		/* Centered on the cover's bottom edge: cover height is 9/10 of the card width. */
		top: calc(100cqw * 0.9 - var(--fab) / 2);
		width: var(--fab);
		height: var(--fab);
		border-radius: 50%;
		background: var(--bg-elev);
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18);
		display: grid;
		place-items: center;
		color: var(--accent-2);
	}
	.fab .ring,
	.fab .glyph {
		grid-area: 1 / 1;
		display: grid;
		place-items: center;
		width: 100%;
		height: 100%;
		transition: opacity 0.12s;
	}
	.fab .glyph {
		opacity: 0;
	}
	.card-item:hover .fab .ring,
	.menu-open .fab .ring,
	.fab:focus-visible .ring,
	.fab.active .ring {
		opacity: 0;
	}
	.card-item:hover .fab .glyph,
	.menu-open .fab .glyph,
	.fab:focus-visible .glyph,
	.fab.active .glyph {
		opacity: 1;
	}
	/* Progress shows in the bottom bar; the button appears on hover or focus. */
	.fab.empty {
		opacity: 0;
		transition: opacity 0.12s;
	}
	.card-item:hover .fab.empty,
	.menu-open .fab.empty,
	.fab.empty:focus-visible {
		opacity: 1;
	}
	.fab.playing {
		background: var(--accent-2);
		color: var(--accent-2-fg);
	}
	/* Finished: a solid second-tone disc with a check. */
	.fab.done {
		background: var(--accent-2);
		color: var(--accent-2-fg);
	}
	.check-glyph {
		width: 60%;
		height: 60%;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.9;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.fab:focus-visible {
		box-shadow:
			var(--focus),
			0 2px 8px rgba(0, 0, 0, 0.18);
	}

	.opts {
		position: absolute;
		top: 12px;
		right: 12px;
		width: 30px;
		height: 30px;
		border-radius: 50%;
		background: color-mix(in srgb, var(--bg-elev) 90%, transparent);
		color: var(--fg);
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
		display: grid;
		place-items: center;
		opacity: 0;
		transition: opacity 0.12s;
	}
	.card-item:hover .opts,
	.menu-open .opts,
	.opts:focus-visible {
		opacity: 1;
	}
	:global([data-scheme='dark']) .card-item {
		box-shadow: none;
	}
</style>
