<script lang="ts">
	import '../app.css';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { goto } from '$app/navigation';
	import Icon from '$lib/components/Icon.svelte';
	import PlayerBar from '$lib/components/PlayerBar.svelte';
	import Toasts from '$lib/components/Toasts.svelte';
	import UpdatePrompt from '$lib/components/UpdatePrompt.svelte';
	import { updates } from '$lib/state/updates.svelte';
	import { dev } from '$app/environment';
	import VideoPanel from '$lib/components/VideoPanel.svelte';
	import { video } from '$lib/state/video.svelte';
	import { session } from '$lib/state/session.svelte';
	import { settings } from '$lib/state/settings.svelte';
	import { player, playerView } from '$lib/state/player.svelte';
	import { initSync, onSyncEvent, refreshOnReturn, waitForPlay } from '$lib/core/sync/engine';
	import type { LibraryItem } from '$lib/core/types';
	import { library } from '$lib/state/library.svelte';
	import { resumeAction } from '$lib/core/sync/last-played';
	import { auth } from '$lib/core/auth/service';
	import { listenForHandoff } from '$lib/core/auth/desktop';
	import { toast } from '$lib/components/toast.svelte';
	import * as repo from '$lib/core/library/repository';
	import { mergeFromWire } from '$lib/core/library/repository';
	import { getFiles } from '$lib/core/storage/files';
	import { clearStaleDownloads } from '$lib/core/integrations/media-sync';
	import { renewUnusedSessions } from '$lib/core/integrations/servers';
	import { getLocale, setLocale } from '$lib/paraglide/runtime';
	import { applyPalette, usableTheme } from '$lib/core/themes';
	import { m } from '$lib/paraglide/messages';
	import AppIcon from '$lib/components/AppIcon.svelte';
	import NowPlaying from '$lib/components/NowPlaying.svelte';
	import { nowPlaying, closeNowPlaying } from '$lib/state/now-playing.svelte';
	import UpgradeDialog from '$lib/components/UpgradeDialog.svelte';
	import TipDialog from '$lib/components/TipDialog.svelte';
	import { openUpgrade, UPGRADE_FROM_PARAM, UPGRADE_PARAM } from '$lib/state/upgrade.svelte';
	import { untrack } from 'svelte';

	let { children } = $props();

	// Theme: the palette from the theme JSON, dark when the system says so
	// unless the user forces a variant.
	$effect(() => {
		const s = settings.value;
		const mq = window.matchMedia('(prefers-color-scheme: dark)');
		const apply = () => {
			const theme = usableTheme(s.app_theme, session.themesUnlocked);
			const dark = s.theme_use_system_mode ? mq.matches : s.theme_use_dark_variant;
			applyPalette(dark ? theme.dark : theme.light, dark);
		};
		apply();
		mq.addEventListener('change', apply);
		document.documentElement.lang = getLocale();
		document.documentElement.dir = (getLocale() as string) === 'ar' ? 'rtl' : 'ltr';
		return () => mq.removeEventListener('change', apply);
	});

	// Startup: session, sync worker, restore the last book paused.
	$effect(() => {
		let cancelled = false;
		let stopHandoff: () => void = () => undefined;
		(async () => {
			await session.init();
			video.init();
			// Desktop app: a session handed back from the browser sign-in.
			stopHandoff = await listenForHandoff(
				async (p, next) => {
					await auth.completeHandoff(p);
					// Back to where sign-in was headed (a plan picked in the upgrade dialog),
					// replacing the login page so Back doesn't return to it.
					// eslint-disable-next-line svelte/no-navigation-without-resolve -- next is a same-origin path from the login page
					await goto(next ?? resolve('/library'), { replaceState: true });
				},
				() => toast.show(m.desktop_rejected(), 'error')
			);
			initSync();
			// A play asks the server about its book first, as on iOS, so it starts from
			// another device's newer position instead of sending this one's. It gives up
			// after 2 s and plays from here: a later answer is dropped.
			player.waitBeforePlay = waitForPlay;
			// Desktop: look for a new version now and then (not in `tauri dev`).
			updates.start({ auto: !dev });
			// What other devices changed since the last visit: the root, preferences,
			// and the weekly missing-items pass when it's due.
			void refreshOnReturn();
			void renewUnusedSessions();
			void repo.purgeAutomaticMarkers();
			void getFiles().then((f) => f.requestPersistence());
			void clearStaleDownloads();
			const last = settings.value.last_item_uuid;
			if (last) {
				const item = await repo.getItem(last);
				if (item && !cancelled) {
					const siblings = await repo.sortedChildren(
						item.parentFolderUuid ? ((await repo.getItem(item.parentFolderUuid)) ?? null) : null
					);
					await player.load(item, { silent: true, siblings });
				}
			}
		})();
		// Cross-device resume after a root fetch, as on iOS: the book in the player
		// moves to a newer position from another device even mid-playback, and
		// another book is loaded only when nothing is playing.
		const off = onSyncEvent(async (event, payload) => {
			if (event !== 'lastPlayed' || !payload) return;
			const local = await repo.getItemByPath(payload.relativePath);
			if (!local) return;
			const { item } = mergeFromWire(local, payload);
			const playing = player.state.playing;
			// The engine's own copy: every save updates it, and unlike the stored
			// row it isn't overwritten by the root merge that fired this event
			// (that merge already wrote the server's date into a root book's row).
			const current = player.state.item;
			// A book about to play counts as playing: a fetch landing then mustn't switch the
			// player away from it, nor reload it paused.
			const action = resumeAction(item, current, playing || player.aboutToPlay);
			if (!action) return;
			// Kept, as iOS's updateInfo does: a book inside a folder isn't in the root
			// merge, and a later play starts from the stored row.
			const adopted: LibraryItem = {
				...local,
				currentTime: item.currentTime,
				lastPlayDate: item.lastPlayDate,
				percentCompleted: item.percentCompleted,
				isFinished: item.isFinished
			};
			await repo.putItem(adopted);
			// Its own folder's books, so Next, Previous and autoplay follow it there.
			const siblings = await repo.sortedChildren(
				local.parentFolderUuid ? ((await repo.getItem(local.parentFolderUuid)) ?? null) : null
			);
			await player.load(adopted, {
				silent: true,
				adopting: true,
				autoplay: action === 'reload' && (playing || player.aboutToPlay),
				siblings
			});
		});
		const onVisible = () => {
			if (document.visibilityState !== 'visible') return;
			void refreshOnReturn(library.folder?.relativePath ?? null);
			void renewUnusedSessions();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			cancelled = true;
			off();
			stopHandoff();
			document.removeEventListener('visibilitychange', onVisible);
		};
	});

	// `?upgrade=pro&from=stream` opens the upgrade dialog (a toast action can link there).
	$effect(() => {
		if (!session.ready) return;
		const q = page.url.searchParams;
		const plan = q.get(UPGRADE_PARAM);
		if (!plan) return;
		untrack(() => {
			const from = q.get(UPGRADE_FROM_PARAM);
			openUpgrade(
				from === 'themes' || from === 'stream' || from === 'cloud' ? from : 'account',
				plan === 'lite' ? 'lite' : 'pro'
			);
			const url = new URL(page.url);
			for (const k of [UPGRADE_PARAM, UPGRADE_FROM_PARAM]) url.searchParams.delete(k);
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- the current URL, minus the dialog's parameters
			void goto(url, { replaceState: true, noScroll: true, keepFocus: true });
		});
	});

	const path = $derived(page.url.pathname);
	const hasPlayer = $derived(playerView.s.item !== null && path !== '/login' && !nowPlaying.open);
</script>

<svelte:head>
	<title>{m.app_name()}</title>
	<link rel="preconnect" href="https://fonts.googleapis.com" />
	<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />
	<link
		rel="stylesheet"
		href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap"
	/>
</svelte:head>

<a class="skip" href="#main">{m.nav_library()}</a>
<!-- The page behind the now playing panel is out of reach until it closes. -->
<div class="shell" class:with-player={hasPlayer} inert={nowPlaying.open}>
	<header class="top">
		<a class="brand" href={resolve('/library')}>
			<AppIcon size={32} />
			<span>{m.app_name()}</span>
		</a>
		<nav aria-label={m.app_name()}>
			<a href={resolve('/library')} aria-current={path.startsWith('/library') ? 'page' : undefined}
				><Icon name="library" size={20} /><span>{m.nav_library()}</span></a
			>
			<a
				href={resolve('/integrations')}
				aria-current={path === '/integrations' ? 'page' : undefined}
				><Icon name="plug" size={20} /><span>{m.nav_integrations()}</span></a
			>
			<a href={resolve('/settings')} aria-current={path === '/settings' ? 'page' : undefined}
				><Icon name="settings" size={20} /><span>{m.nav_settings()}</span></a
			>
			<a href={resolve('/tips')} aria-current={path === '/tips' ? 'page' : undefined}
				><Icon name="heart" size={20} /><span>{m.tip_jar()}</span></a
			>
			{#if session.signedIn}
				<a href={resolve('/account')} aria-current={path === '/account' ? 'page' : undefined}
					><Icon name="account" size={20} /><span>{m.nav_account()}</span></a
				>
			{:else}
				<a href={resolve('/login')} aria-current={path === '/login' ? 'page' : undefined}
					><Icon name="account" size={20} /><span>{m.nav_sign_in()}</span></a
				>
			{/if}
		</nav>
	</header>
	<main id="main">
		<!-- Pages show their own loading placeholders; nothing here until the session is known. -->
		{#if session.ready}
			{@render children()}
		{/if}
	</main>
</div>
{#if nowPlaying.uuid && session.ready}
	<!-- Not keyed: when playback moves on, the open panel swaps books without sliding again. -->
	<NowPlaying uuid={nowPlaying.uuid} onclose={closeNowPlaying} />
{/if}
<PlayerBar />
<VideoPanel />
<UpdatePrompt />
<Toasts />
<UpgradeDialog />
<TipDialog />
<!-- The player's media element parks here when no surface shows it. Off-screen, never display:none, so playback continues. -->
<div id="media-stash" class="media-stash" aria-hidden="true"></div>
<select
	class="visually-hidden"
	aria-label={m.settings_language()}
	onchange={(e) => setLocale((e.target as HTMLSelectElement).value as 'en')}
>
	<option value="en" selected>English</option>
</select>

<style>
	.media-stash {
		position: fixed;
		width: 1px;
		height: 1px;
		left: -10px;
		top: -10px;
		overflow: hidden;
		opacity: 0;
		pointer-events: none;
	}
	.media-stash :global(video) {
		width: 1px;
		height: 1px;
	}
	.skip {
		position: absolute;
		left: -999px;
		top: 8px;
		background: var(--accent);
		color: var(--accent-fg);
		padding: 8px 12px;
		border-radius: 8px;
		z-index: 100;
	}
	.skip:focus {
		left: 8px;
	}
	.shell {
		min-height: 100vh;
		display: grid;
		grid-template-rows: auto 1fr;
	}
	.shell.with-player {
		padding-bottom: var(--player-height);
	}
	.top {
		position: sticky;
		top: 0;
		z-index: 10;
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 12px 44px;
		background: var(--bg-elev);
		box-shadow: var(--shadow-header);
	}
	.brand {
		display: flex;
		align-items: center;
		gap: 10px;
		text-decoration: none;
		font: var(--text-h4);
		font-weight: 700;
	}
	nav {
		display: flex;
		gap: 8px;
	}
	nav a {
		display: inline-flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: 4px 12px;
		border-radius: 8px;
		text-decoration: none;
		color: var(--fg-muted);
		font: var(--text-paragraph-1);
		font-weight: 500;
		min-width: 72px;
	}
	nav a:hover {
		color: var(--fg);
	}
	nav a[aria-current='page'] {
		color: var(--accent);
	}
	main {
		width: 100%;
		padding: 28px 44px 40px;
	}
	/* On a phone the bar must fit the screen: with the desktop padding it was
	   about 413px wide and gave every page a sideways scroll. */
	@media (max-width: 600px) {
		.top {
			padding: 10px 16px;
		}
		nav {
			gap: 2px;
		}
		/* Icons only, but each item keeps its name for screen readers. */
		nav span {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
			white-space: nowrap;
		}
		nav a {
			min-width: 0;
			padding: 6px 10px;
		}
		main {
			padding: 16px;
		}
	}
	@media (max-width: 359px) {
		.brand span {
			display: none;
		}
	}
</style>
