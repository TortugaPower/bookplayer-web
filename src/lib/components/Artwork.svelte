<script lang="ts">
	import {
		getArtwork,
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

	/** A cover and a key that says which one it is, to skip reloading the same image. */
	type Cover = { key: string; blob: Blob | null; remote: string | null };
	async function coverOf(it: LibraryItem): Promise<Cover | null> {
		const blob = await getArtwork(it.uuid);
		if (blob) return { key: `${it.uuid}:${blob.size}:${blob.type}`, blob, remote: null };
		const remote = fresh(it.artworkURL);
		return remote ? { key: remote, blob: null, remote } : null;
	}

	$effect(() => {
		let objectUrl: string | null = null;
		let cancelled = false;
		let shownKey: string | null | undefined;
		const it = item;
		const container = it.type !== ItemType.BOOK;
		const load = () => {
			findCover(it).then((cover) => {
				const key = cover?.key ?? null;
				if (cancelled || key === shownKey) return;
				shownKey = key;
				if (objectUrl) URL.revokeObjectURL(objectUrl);
				objectUrl = cover?.blob ? URL.createObjectURL(cover.blob) : null;
				url = objectUrl ?? cover?.remote ?? null;
			});
		};
		load();
		// Reload when this item's artwork is replaced or removed. A folder also
		// follows its books: one may gain a cover, or the first one may change.
		// The key only skips repeat library notifications: a replaced image of the
		// same size and type must still show.
		const offArt = onArtworkChange((changed) => {
			if (container || changed === it.uuid) {
				shownKey = undefined;
				load();
			}
		});
		const offLibrary = container ? onLibraryChange(load) : () => undefined;
		return () => {
			cancelled = true;
			offArt();
			offLibrary();
			if (objectUrl) URL.revokeObjectURL(objectUrl);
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
