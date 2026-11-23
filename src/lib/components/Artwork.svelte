<script lang="ts" module>
	import { onArtworkChange as onArtworkReplaced } from '$lib/core/library/repository';

	/**
	 * Bumped when a book's artwork is replaced, so a new image of the same size
	 * and type doesn't reuse the old one's URL. Subscribed once, before any
	 * cover, so the count is current when covers reload.
	 */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping only, nothing renders from it
	const generation = new Map<string, number>();
	onArtworkReplaced((changed) => generation.set(changed, (generation.get(changed) ?? 0) + 1));

	/**
	 * Blob URLs shared by every cover showing the same image, so a list that
	 * re-renders, or a second view of the same book, reuses the decoded image
	 * instead of loading a new URL (which shows as a blink).
	 */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping only, nothing renders from it
	const blobUrls = new Map<string, { url: string; refs: number }>();

	function takeBlobUrl(key: string, blob: Blob): string {
		const hit = blobUrls.get(key);
		if (hit) {
			hit.refs++;
			return hit.url;
		}
		const url = URL.createObjectURL(blob);
		blobUrls.set(key, { url, refs: 1 });
		return url;
	}

	function releaseBlobUrl(key: string): void {
		const hit = blobUrls.get(key);
		if (!hit || --hit.refs > 0) return;
		blobUrls.delete(key);
		URL.revokeObjectURL(hit.url);
	}

	/**
	 * A signed link changes on every library fetch while the image stays the
	 * same: its path without the signature says which image it is.
	 */
	function imageOf(url: string): string {
		try {
			const u = new URL(url);
			return u.origin + u.pathname;
		} catch {
			return url;
		}
	}
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import {
		getArtwork,
		getItem,
		onArtworkChange,
		onLibraryChange,
		sortedChildren
	} from '$lib/core/library/repository';
	import { ItemType, type LibraryItem } from '$lib/core/types';
	import { presignedIsFresh } from '$lib/core/api/client';
	import FolderArt from './FolderArt.svelte';

	/**
	 * `fill` makes the artwork size to its container instead of a fixed square.
	 * `placeholder` is what shows when there is no cover.
	 */
	let {
		item,
		size = 56,
		fill = false,
		placeholder = 'note'
	}: {
		item: LibraryItem;
		size?: number;
		fill?: boolean;
		placeholder?: 'note' | 'folder' | 'bound';
	} = $props();
	let url = $state<string | null>(null);

	// A signed cover link that has expired would only fail; the next folder
	// fetch brings a fresh one.
	const fresh = (u: string | null | undefined) => (presignedIsFresh(u ?? null, 0) ? u! : null);

	/**
	 * The item's own cover, local first. A folder or bound book without one
	 * borrows the first book inside that has a cover, skipping subfolders, as
	 * the iOS app does.
	 */
	async function findCover(it: LibraryItem): Promise<Cover | null> {
		const own = await coverOf(it);
		if (own || it.type === ItemType.BOOK) return own;
		for (const child of await sortedChildren(it)) {
			if (child.type !== ItemType.BOOK) continue;
			const cover = await coverOf(child);
			if (cover) return cover;
		}
		return null;
	}

	/** A cover and a key that says which image it is, to skip reloading the same one. */
	type Cover = { key: string; blob: Blob | null; remote: string | null };
	async function coverOf(it: LibraryItem): Promise<Cover | null> {
		const blob = await getArtwork(it.uuid);
		if (blob) {
			const key = `${it.uuid}:${generation.get(it.uuid) ?? 0}:${blob.size}:${blob.type}`;
			return { key, blob, remote: null };
		}
		const remote = fresh(it.artworkURL);
		return remote ? { key: imageOf(remote), blob: null, remote } : null;
	}

	// What decides the image, read as plain values: a library refresh hands in a
	// new item object (and a re-signed link) for the same cover, and rerunning
	// for that is what made covers blink.
	const uuid = $derived(item.uuid);
	const type = $derived(item.type);
	// Freshness counts: after expired links, a fetch's new link to the same image
	// must still bring the cover back.
	const remoteImage = $derived(fresh(item.artworkURL) ? imageOf(item.artworkURL!) : null);

	$effect(() => {
		void remoteImage;
		let heldBlob: string | null = null;
		let cancelled = false;
		let shownKey: string | null | undefined;
		const id = uuid;
		const container = type !== ItemType.BOOK;
		const load = () => {
			// The stored row: a refresh may have re-signed the link since this ran.
			void getItem(id)
				.then((stored) => findCover(stored ?? untrack(() => item)))
				.then((cover) => {
					const key = cover?.key ?? null;
					if (cancelled || key === shownKey) return;
					shownKey = key;
					const previous = heldBlob;
					heldBlob = cover?.blob ? key : null;
					url = cover?.blob ? takeBlobUrl(key!, cover.blob) : (cover?.remote ?? null);
					if (previous) releaseBlobUrl(previous);
				});
		};
		load();
		// Reload when this item's artwork is replaced or removed. A folder also
		// follows its books: one may gain a cover, or the first one may change.
		// The key only skips repeat library notifications: a replaced image of the
		// same size and type must still show.
		const offArt = onArtworkChange((changed) => {
			if (container || changed === id) {
				shownKey = undefined;
				load();
			}
		});
		const offLibrary = container ? onLibraryChange(load) : () => undefined;
		return () => {
			cancelled = true;
			offArt();
			offLibrary();
			if (heldBlob) releaseBlobUrl(heldBlob);
		};
	});
</script>

<div
	class="art"
	class:art-placeholder={!url}
	class:fill
	style:width={fill ? undefined : `${size}px`}
	style:height={fill ? undefined : `${size}px`}
	aria-hidden="true"
>
	{#if url}
		<img
			src={url}
			alt=""
			loading="lazy"
			onerror={() => {
				// A remote cover that fails to load shows the note, not a broken-image icon.
				url = null;
			}}
		/>
	{:else}
		<FolderArt kind={placeholder} />
	{/if}
</div>

<style>
	.art {
		flex: none;
		border-radius: 8px;
		overflow: hidden;
	}
	.art.fill {
		width: 100%;
		height: 100%;
		border-radius: 0;
	}
	img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}
</style>
