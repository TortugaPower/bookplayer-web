<script lang="ts">
	import { openUpgrade } from '$lib/state/upgrade.svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import Icon from '$lib/components/Icon.svelte';
	import ServerIcon from '$lib/components/ServerIcon.svelte';
	import LibraryCard from '$lib/components/LibraryCard.svelte';
	import SkeletonGrid from '$lib/components/SkeletonGrid.svelte';
	import ServerBookSheet from '$lib/components/ServerBookSheet.svelte';
	import AddServerSheet from '$lib/components/AddServerSheet.svelte';
	import ServerPlacementSheet from '$lib/components/ServerPlacementSheet.svelte';
	import { toast } from '$lib/components/toast.svelte';
	import {
		getConnection,
		onConnectionsChange,
		type Connection
	} from '$lib/core/integrations/connections';
	import {
		listServers,
		markExpired,
		serverAuth,
		updateServer,
		isServerKind
	} from '$lib/core/integrations/servers';
	import {
		PAGE_SIZE,
		SessionExpiredError,
		UnreachableError,
		clientFor,
		type ServerAuth,
		type ServerBook,
		type ServerLibrary
	} from '$lib/core/integrations/media-servers';
	import {
		MultiFileError,
		StreamTierError,
		downloadBooks,
		linkedServerItems,
		streamBooks,
		type ServerImportResult
	} from '$lib/core/integrations/media-sync';
	import { onResourcesChange } from '$lib/core/integrations/external';
	import { ItemType, type LibraryItem } from '$lib/core/types';
	import { parentPath } from '$lib/core/paths';
	import { SvelteSet } from 'svelte/reactivity';
	import { tick } from 'svelte';
	import { m } from '$lib/paraglide/messages';

	const id = $derived(page.params.id ?? '');

	let server = $state<Connection | null>(null);
	let servers = $state<Connection[]>([]);
	let libraries = $state<ServerLibrary[]>([]);
	let libraryId = $state<string | null>(null);
	let books = $state<ServerBook[]>([]);
	let total = $state(0);
	let loading = $state(false);
	let problem = $state<'expired' | 'unreachable' | 'no-libraries' | 'error' | null>(null);
	let errorText = $state('');
	let tab = $state<'books' | 'authors'>('books');
	/** Books view: everything, only what isn't in the library yet, or only what is. */
	let have = $state<'all' | 'new' | 'added'>('all');
	let selecting = $state(false);
	let searching = $state(false);
	let searchButton = $state<HTMLButtonElement>();
	/** Close search and give focus back to its button, not to the top of the page. */
	async function closeSearch() {
		query = '';
		searching = false;
		await tick();
		searchButton?.focus();
	}
	let query = $state('');
	let authorFilter = $state<string | null>(null);
	const selected = new SvelteSet<string>();
	let linked = $state<Set<string>>(new Set());
	let detail = $state<ServerBook | null>(null);
	let showDetail = $state(false);
	let showReauth = $state(false);
	// The server as it was when the sheet opened: the live one is replaced on every
	// connection change (a token refresh), which would reset the form mid-password.
	let reauthServer = $state<Connection | null>(null);
	function signInAgain() {
		reauthServer = server;
		showReauth = true;
	}
	let working = $state<string | null>(null);
	let sentinel = $state<HTMLElement>();

	async function refreshLinked() {
		linked = await linkedServerItems();
	}

	$effect(() => {
		void refreshLinked();
		return onResourcesChange(() => void refreshLinked());
	});

	$effect(() => {
		const current = id;
		void open(current);
		return onConnectionsChange(async () => {
			servers = await listServers();
			const fresh = await getConnection(current);
			// Signing in again clears the expired state: reload.
			if (fresh && server?.server?.expired && !fresh.server?.expired) void open(current);
			else if (fresh) server = fresh;
		});
	});

	// A 403 is this user's permissions, not the sign-in: an ordinary error.
	const isSignedOut = (err: unknown) => err instanceof SessionExpiredError && err.status !== 403;

	function fail(err: unknown) {
		if (err instanceof SessionExpiredError && err.status === 403) {
			problem = 'error';
			errorText = 'HTTP 403';
		} else if (isSignedOut(err)) {
			problem = 'expired';
			if (server) void markExpired(server.id);
		} else if (err instanceof UnreachableError) problem = 'unreachable';
		else {
			problem = 'error';
			errorText = err instanceof Error ? err.message : String(err);
		}
	}

	async function open(serverId: string) {
		problem = null;
		books = [];
		total = 0;
		libraries = [];
		selected.clear();
		authorFilter = null;
		servers = await listServers();
		const c = await getConnection(serverId);
		if (!c || !isServerKind(c.kind)) {
			await goto(resolve('/integrations'));
			return;
		}
		server = c;
		loading = true;
		try {
			const client = clientFor(c.kind);
			const auth = await serverAuth(c);
			if (!auth.token) throw new SessionExpiredError();
			libraries = await client.libraries(auth);
			if (!libraries.length) {
				problem = 'no-libraries';
				return;
			}
			const saved = c.server?.selectedLibraryId;
			libraryId = libraries.some((l) => l.id === saved) ? saved! : libraries[0].id;
			if (libraryId !== saved)
				await updateServer(c.id, { server: { selectedLibraryId: libraryId } });
			if (c.server?.expired) await updateServer(c.id, { server: { expired: false } });
			await loadMore();
		} catch (err) {
			fail(err);
			// Signed out (a server updated to Audiobookshelf 3.0.0, a session ended):
			// straight to the password. Cancelling leaves the notice and its button.
			if (isSignedOut(err) && serverId === id) signInAgain();
		} finally {
			loading = false;
		}
	}

	async function switchLibrary(next: string) {
		if (!server || next === libraryId) return;
		libraryId = next;
		books = [];
		total = 0;
		selected.clear();
		await updateServer(server.id, { server: { selectedLibraryId: next } });
		await loadMore();
	}

	/**
	 * Covers carry the token in their link, and an Audiobookshelf token lasts an
	 * hour: checked every minute (refreshed when about to expire), so a cover
	 * scrolled into view later still loads, and as soon as the connection
	 * changes (signed in again).
	 */
	let coverAuth = $state<ServerAuth | null>(null);
	$effect(() => {
		const current = id;
		let live = true;
		const renew = async () => {
			const c = await getConnection(current);
			if (!c || !isServerKind(c.kind)) return;
			const next = await serverAuth(c);
			// Not a late answer for the server this page showed before.
			if (live && next.token !== coverAuth?.token) coverAuth = next;
		};
		void renew();
		const timer = setInterval(() => void renew(), 60_000);
		const off = onConnectionsChange(() => void renew());
		return () => {
			live = false;
			off();
			clearInterval(timer);
		};
	});
	const coverOf = (b: ServerBook) =>
		server && coverAuth && isServerKind(server.kind)
			? clientFor(server.kind).coverUrl(coverAuth, b)
			: b.coverUrl;

	const done = $derived(books.length > 0 && books.length >= total);

	async function loadMore() {
		if (!server || !libraryId || !isServerKind(server.kind)) return;
		if (books.length > 0 && books.length >= total) return;
		loading = true;
		try {
			const page = await clientFor(server.kind).books(
				await serverAuth(server),
				libraryId,
				books.length
			);
			books = [...books, ...page.items];
			total = page.items.length < PAGE_SIZE ? books.length : page.total;
		} catch (err) {
			fail(err);
		} finally {
			loading = false;
		}
	}

	// Load the next page when the end of the grid scrolls into view.
	$effect(() => {
		if (!sentinel) return;
		const io = new IntersectionObserver((entries) => {
			if (entries.some((e) => e.isIntersecting) && !loading && !problem) void loadMore();
		});
		io.observe(sentinel);
		return () => io.disconnect();
	});

	// Search filters what is loaded, like Android.
	const visible = $derived(
		books.filter((b) => {
			if (authorFilter && b.author !== authorFilter) return false;
			if (have !== 'all' && inLibrary(b) !== (have === 'added')) return false;
			const q = query.trim().toLowerCase();
			return !q || b.title.toLowerCase().includes(q) || (b.author ?? '').toLowerCase().includes(q);
		})
	);
	const authors = $derived(
		[...new Map(books.filter((b) => b.author).map((b) => [b.author!, 0])).keys()]
			.map((name) => ({ name, count: books.filter((b) => b.author === name).length }))
			.filter((a) => !query.trim() || a.name.toLowerCase().includes(query.trim().toLowerCase()))
			.sort((a, b) => a.name.localeCompare(b.name))
	);
	const inLibrary = (b: ServerBook) => !!server && linked.has(`${server.kind}:${b.id}`);

	function toggle(b: ServerBook) {
		if (selected.has(b.id)) selected.delete(b.id);
		else selected.add(b.id);
	}

	function openBook(b: ServerBook) {
		detail = b;
		showDetail = true;
	}

	/** The server's book in the shape the library card draws. */
	function asItem(b: ServerBook): LibraryItem {
		return {
			uuid: `server:${b.id}`,
			title: b.title,
			author: b.author,
			duration: b.duration,
			currentTime: 0,
			percentCompleted: 0,
			relativePath: b.fileName ?? b.title,
			remoteURL: null,
			artworkURL: coverOf(b),
			originalFileName: b.fileName,
			orderRank: 0,
			isFinished: false,
			lastPlayDate: null,
			parentFolderUuid: null,
			type: ItemType.BOOK,
			synced: false,
			hasLocalFile: false
		};
	}
	const bookById = $derived(new Map(books.map((b) => [`server:${b.id}`, b])));
	const fromItem = (item: LibraryItem) => bookById.get(item.uuid)!;

	function stopSelecting() {
		selecting = false;
		selected.clear();
	}

	function report(r: ServerImportResult, streamed: boolean) {
		const parts = [];
		const [first] = r.added;
		if (r.added.length === 1)
			parts.push(
				streamed
					? m.server_added_stream_one({ title: first.title })
					: m.server_added_download_one({ title: first.title })
			);
		else if (r.added.length)
			parts.push(
				streamed
					? m.server_added_stream({ count: r.added.length })
					: m.server_added_download({ count: r.added.length })
			);
		if (r.skipped) parts.push(m.server_already_added({ count: r.skipped }));
		if (r.noAudio) parts.push(m.server_no_audio({ count: r.noAudio }));
		if (r.failed.length) parts.push(m.server_failed({ titles: r.failed.join(', ') }));
		// Opens the folder the new items landed in.
		const folder = first ? parentPath(first.relativePath) : null;
		const action =
			folder === null
				? undefined
				: {
						label: m.server_see_in_library(),
						href: folder ? resolve('/library/[...path]', { path: folder }) : resolve('/library')
					};
		toast.show(parts.join(' '), r.failed.length && !r.added.length ? 'error' : 'info', { action });
	}

	async function act(kind: 'stream' | 'download', list: ServerBook[]) {
		if (!server || !list.length) return;
		working = kind === 'stream' ? m.server_adding() : m.server_downloading({ count: list.length });
		try {
			const r =
				kind === 'stream'
					? await streamBooks(server, list)
					: await downloadBooks(server, list, (d, t) => {
							working = m.server_downloading_progress({ done: d, total: t });
						});
			report(r, kind === 'stream');
			stopSelecting();
			showDetail = false;
			// Then where they go, as the phone apps ask after an import.
			if (r.added.length) {
				placed = r.added;
				showPlacement = true;
			}
		} catch (err) {
			if (err instanceof StreamTierError) openUpgrade('stream');
			else if (err instanceof MultiFileError) toast.show(m.server_multi_file(), 'error');
			else fail(err);
		} finally {
			working = null;
		}
	}

	const selectedBooks = $derived(books.filter((b) => selected.has(b.id)));

	let placed = $state<LibraryItem[]>([]);
	let showPlacement = $state(false);
</script>

<svelte:head><title>{server?.name ?? m.server_browse()} · {m.app_name()}</title></svelte:head>

<div class="library">
	<header class="head">
		<!-- Breadcrumb in the title row, like the book page: Library › server. -->
		<nav class="crumbs" aria-label={m.detail_breadcrumb_library()}>
			<a class="crumb" href={resolve('/library')} aria-label={m.detail_breadcrumb_library()}
				><span class="crumb-text" aria-hidden="true">{m.detail_breadcrumb_library()}</span><span
					class="crumb-back"
					aria-hidden="true"><Icon name="back" /></span
				></a
			>
			<span class="sep first" aria-hidden="true">›</span>
			{#if server}
				<label class="title-switch">
					<ServerIcon kind={server.kind} size={34} />
					<select
						class="page-title"
						value={server.id}
						aria-label={m.server_switch()}
						onchange={(e) =>
							goto(resolve('/servers/[id]', { id: (e.target as HTMLSelectElement).value }))}
					>
						{#each servers as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
					</select>
				</label>
				<span class="sep" aria-hidden="true">›</span>
				<!-- Books or Authors, switched the same way as the server. -->
				<label class="title-switch">
					<select class="page-title" bind:value={tab} aria-label={m.server_view()}>
						<option value="books">{m.server_tab_books()}</option>
						<option value="authors">{m.server_tab_authors()}</option>
					</select>
				</label>
			{/if}
		</nav>
		<div class="actions">
			{#if working && !selecting}<span class="muted">{working}</span>{/if}
		</div>
	</header>

	<!-- Selection swaps the filter row for the selection bar, as in the library. -->
	{#if selecting}
		<div class="toolbar selection">
			<span class="count" aria-live="polite"
				>{working ?? m.library_selected({ count: selected.size })}</span
			>
			<div class="actions">
				<button
					type="button"
					class="btn"
					onclick={() => visible.forEach((b) => selected.add(b.id))}
					disabled={!!working}>{m.library_select_all()}</button
				>
				<button
					type="button"
					class="btn"
					onclick={() => act('stream', selectedBooks)}
					disabled={selected.size === 0 || !!working}
					>{m.server_stream()} <Icon name="play" size={18} /></button
				>
				<button
					type="button"
					class="btn"
					onclick={() => act('download', selectedBooks)}
					disabled={selected.size === 0 || !!working}
					>{m.server_download()} <Icon name="download" size={18} /></button
				>
				<button type="button" class="btn done" onclick={stopSelecting}>{m.library_done()}</button>
			</div>
		</div>
	{:else}
		<div class="toolbar">
			<div class="chips">
				{#if tab === 'books'}
					<div class="chips" role="group" aria-label={m.server_filter()}>
						<button
							type="button"
							class="btn chip"
							aria-pressed={have === 'all'}
							onclick={() => (have = 'all')}>{m.server_filter_all()}</button
						>
						<button
							type="button"
							class="btn chip"
							aria-pressed={have === 'new'}
							onclick={() => (have = 'new')}>{m.server_filter_new()}</button
						>
						<button
							type="button"
							class="btn chip"
							aria-pressed={have === 'added'}
							onclick={() => (have = 'added')}>{m.server_filter_added()}</button
						>
					</div>
				{/if}
				{#if authorFilter && tab === 'books'}
					<button
						type="button"
						class="btn chip"
						aria-pressed="true"
						onclick={() => (authorFilter = null)}
						>{authorFilter} <Icon name="close" size={14} /></button
					>
				{/if}
				{#if libraries.length > 1}
					<label class="btn chip lib">
						<span class="visually-hidden">{m.server_switch_library()}</span>
						<select
							value={libraryId}
							onchange={(e) => switchLibrary((e.target as HTMLSelectElement).value)}
						>
							{#each libraries as l (l.id)}<option value={l.id}>{l.name}</option>{/each}
						</select>
					</label>
				{/if}
			</div>
			<div class="tools">
				{#if searching || query}
					<label class="search">
						<Icon name="search" size={20} />
						<input
							type="search"
							bind:value={query}
							placeholder={m.server_search()}
							aria-label={m.server_search()}
							onblur={() => {
								if (!query.trim()) searching = false;
							}}
							onkeydown={(e) => {
								if (e.key === 'Escape') void closeSearch();
							}}
						/>
					</label>
					<!-- Phone only: the field takes the row, so this closes it like iOS. Pressing it
					     keeps focus in the field: an empty field closes search on blur, which would
					     take Cancel away before its click and let the tap land on what comes back. -->
					<button
						type="button"
						class="cancel"
						onmousedown={(e) => e.preventDefault()}
						onclick={closeSearch}>{m.common_cancel()}</button
					>
				{:else}
					<button
						bind:this={searchButton}
						type="button"
						class="plain"
						onclick={async () => {
							searching = true;
							await tick();
							document.querySelector<HTMLInputElement>('.search input')?.focus();
						}}
						aria-label={m.server_search()}><Icon name="search" size={24} /></button
					>
				{/if}
				{#if tab === 'books'}
					<button
						type="button"
						class="btn chip"
						onclick={() => (selecting = true)}
						disabled={books.length === 0}>{m.library_select()}</button
					>
				{/if}
			</div>
		</div>
	{/if}

	{#if problem === 'expired'}
		<div class="notice">
			<p>{m.server_session_expired({ name: server?.name ?? '' })}</p>
			<button type="button" class="btn primary" onclick={signInAgain}>{m.server_sign_in()}</button>
		</div>
	{:else if problem === 'unreachable'}
		<div class="notice">
			<p>{m.server_unreachable_short({ url: server?.server?.url ?? '' })}</p>
			<button type="button" class="btn primary" onclick={() => server && open(server.id)}
				>{m.server_try_again()}</button
			>
		</div>
	{:else if problem === 'no-libraries'}
		<p class="muted center">{m.server_no_libraries()}</p>
	{:else if problem === 'error'}
		<div class="notice">
			<p>{m.server_fetch_failed()} {errorText}</p>
			<button type="button" class="btn" onclick={() => server && open(server.id)}
				>{m.server_try_again()}</button
			>
		</div>
	{/if}

	{#if tab === 'books'}
		{#if !problem && !loading && books.length === 0}
			<p class="muted center">{m.server_empty_library()}</p>
		{:else if books.length && visible.length === 0}
			<p class="muted center">{m.server_no_results()}</p>
		{/if}
		{#if loading && books.length === 0 && !problem}
			<SkeletonGrid />
		{/if}
		<ul class="grid">
			{#each visible as b (b.id)}
				<LibraryCard
					item={asItem(b)}
					selectable={selecting}
					selected={selected.has(b.id)}
					badge={inLibrary(b) ? m.server_in_library() : undefined}
					onopen={(item) => openBook(fromItem(item))}
					onoptions={(item) => openBook(fromItem(item))}
					ontoggle={(item) => toggle(fromItem(item))}
				/>
			{/each}
			<!-- Loading the next page: placeholder cards where the new ones will appear. -->
			{#if loading && books.length > 0}<SkeletonGrid inline count={6} />{/if}
		</ul>
		{#if !done && !problem}
			<div bind:this={sentinel} class="more"></div>
		{/if}
	{:else}
		{#if loading && books.length === 0 && !problem}
			<SkeletonGrid count={6} />
		{:else if authors.length === 0}
			<p class="muted center">{m.server_no_authors()}</p>
		{/if}
		<ul class="authors">
			{#each authors as a (a.name)}
				<li>
					<button
						type="button"
						onclick={() => {
							authorFilter = a.name;
							tab = 'books';
						}}
					>
						<span class="initials"
							>{a.name
								.split(/\s+/)
								.map((p) => p[0])
								.slice(0, 2)
								.join('')}</span
						>
						<span class="stack"
							><span class="name">{a.name}</span><span class="sub"
								>{m.server_author_books({ count: a.count })}</span
							></span
						>
					</button>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<ServerBookSheet
	bind:open={showDetail}
	book={detail && { ...detail, coverUrl: coverOf(detail) }}
	{server}
	inLibrary={detail ? inLibrary(detail) : false}
	busy={!!working}
	onstream={(b) => act('stream', [b])}
	ondownload={(b) => act('download', [b])}
/>
<AddServerSheet bind:open={showReauth} reauth={reauthServer} />
<ServerPlacementSheet bind:open={showPlacement} items={placed} />

<style>
	/* Same frame as the library page, so a server reads as another shelf. */
	.library {
		position: relative;
		min-height: 60vh;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-bottom: 18px;
		min-height: var(--control-h);
	}
	.crumbs {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.crumb {
		font: var(--text-h2);
		letter-spacing: var(--tracking-tight);
		color: var(--fg-muted);
		text-decoration: none;
		white-space: nowrap;
	}
	.crumb:hover {
		color: var(--fg);
	}
	.sep {
		font: var(--text-h2);
		color: var(--fg-muted);
	}
	.crumb-back {
		display: none;
	}
	.cancel {
		display: none;
		flex: none;
		padding: 0 4px;
		height: var(--control-h);
		color: var(--accent);
		font: var(--text-h4);
	}
	/* Same phone toolbar as the library: the filters share the first row,
	   search starts the second and Select sits at its end. While searching,
	   the field and Cancel take that row. */
	@media (max-width: 600px) {
		.toolbar:not(.selection) {
			flex-direction: column;
			align-items: stretch;
		}
		.toolbar:not(.selection) > .chips > .chips {
			flex: 1 0 100%;
			flex-wrap: nowrap;
			gap: 8px;
		}
		/* Sized by their text, not equal: "Not in library" is long. */
		.toolbar:not(.selection) > .chips > .chips > .chip {
			flex: 1 1 auto;
			min-width: 0;
			padding-inline: 12px;
			white-space: nowrap;
		}
		.toolbar:not(.selection) .tools {
			flex-wrap: nowrap;
			gap: 8px;
		}
		.tools > .plain {
			margin-right: auto;
		}
		.tools:has(> .search) > :not(.search, .cancel) {
			display: none;
		}
		.tools > .search {
			flex: 1;
			min-width: 0;
		}
		.tools > .cancel {
			display: block;
		}
		.search input {
			min-width: 0;
			width: 100%;
		}
	}
	/* On a phone the whole trail doesn't fit: Library becomes a back arrow, as
	   in a library folder, the titles get smaller and a long server name is
	   cut off rather than pushing the page sideways. */
	@media (max-width: 600px) {
		.crumbs {
			gap: 4px;
		}
		.crumb-text,
		.sep.first {
			display: none;
		}
		.crumb-back {
			display: grid;
			place-items: center;
			width: 36px;
			height: 36px;
			border-radius: 50%;
		}
		.sep,
		.crumbs .title-switch select {
			font: var(--text-h3);
		}
		.title-switch {
			gap: 8px;
			flex: 0 1 auto;
		}
		.title-switch :global(.tile) {
			flex: none;
		}
		/* A select sized to its text won't shrink below it: cap the server
		   name so Books still fits beside it. */
		.crumbs .title-switch select {
			max-width: calc(100vw - 230px);
			overflow: hidden;
		}
	}
	.title-switch {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}
	.title-switch select {
		/* A select doesn't inherit the heading font; give it the library title's. */
		font: var(--text-h2);
		letter-spacing: var(--tracking-tight);
		/* Size to the picked option, not the longest one, so the arrow sits right after it. */
		field-sizing: content;
		appearance: none;
		border: 0;
		background: transparent;
		color: var(--fg);
		padding: 0 22px 0 0;
		cursor: pointer;
		min-width: 0;
		text-overflow: ellipsis;
		background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='18' height='18' viewBox='0 0 24 24' fill='%238f8e95'><path d='M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z'/></svg>");
		background-repeat: no-repeat;
		background-position: right center;
	}
	.actions {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.done {
		background: transparent;
		font-weight: 600;
	}
	.toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
		margin-bottom: 28px;
	}
	.chips,
	.tools {
		display: flex;
		align-items: center;
		gap: 12px;
		flex-wrap: wrap;
	}
	.lib select {
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		padding: 0;
		cursor: pointer;
	}
	.plain {
		width: var(--control-h);
		height: var(--control-h);
		display: grid;
		place-items: center;
		border-radius: 50%;
		color: var(--primary);
	}
	.plain:hover {
		background: var(--bg-sunken);
	}
	.search {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 14px;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--bg-elev);
		color: var(--fg-muted);
		height: var(--control-h);
	}
	.search input {
		border: 0;
		background: transparent;
		padding: 0;
		min-width: 200px;
		color: var(--fg);
		font-size: 15px;
	}
	.search input:focus {
		outline: none;
		box-shadow: none;
	}
	.grid {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(clamp(165px, 11vw, 192px), 1fr));
		gap: clamp(14px, 1.4vw, 22px);
	}
	.notice {
		display: flex;
		align-items: center;
		gap: 16px;
		flex-wrap: wrap;
		padding: 14px 16px;
		margin-bottom: 18px;
		border-radius: 12px;
		background: var(--bg-elev);
		border: 1px solid var(--border);
	}
	.notice p {
		margin: 0;
		flex: 1;
		min-width: 220px;
	}
	.center {
		text-align: center;
		padding: 60px 20px;
	}
	.more {
		min-height: 40px;
		text-align: center;
		padding-top: 18px;
	}
	.authors {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
		gap: clamp(14px, 1.4vw, 22px);
	}
	.authors button {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 14px 16px;
		border-radius: 16px;
		background: var(--bg-elev);
		box-shadow: 0 1px 3px rgba(20, 20, 40, 0.08);
		text-align: left;
		color: var(--fg);
		transition:
			transform 0.12s,
			box-shadow 0.12s;
	}
	.authors button:hover {
		transform: translateY(-2px);
		box-shadow: var(--shadow);
	}
	.initials {
		width: 44px;
		height: 44px;
		border-radius: 50%;
		background: var(--bg-sunken);
		display: grid;
		place-items: center;
		font-weight: 600;
		flex: none;
	}
	.stack {
		display: grid;
		gap: 2px;
		min-width: 0;
	}
	.name {
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.sub {
		color: var(--fg-muted);
		font: var(--text-paragraph-2);
	}
	.selection {
		min-height: var(--control-h);
	}
	.count {
		font: var(--text-h4);
		font-variant-numeric: tabular-nums;
	}
</style>
