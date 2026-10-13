<script lang="ts">
	import { getArtwork, onArtworkChange } from '$lib/core/library/repository';
	import type { LibraryItem } from '$lib/core/types';
	import { presignedIsFresh } from '$lib/core/api/client';
	import FolderArt from './FolderArt.svelte';

	/** `fill` makes the artwork size to its container instead of a fixed square. */
	let {
		item,
		size = 56,
		fill = false
	}: { item: LibraryItem; size?: number; fill?: boolean } = $props();
	let url = $state<string | null>(null);

	$effect(() => {
		let objectUrl: string | null = null;
		let cancelled = false;
		const uuid = item.uuid;
		// A signed cover link that has expired would only fail; the next folder
		// fetch brings a fresh one.
		const remote = presignedIsFresh(item.artworkURL, 0) ? item.artworkURL : null;
		const load = () => {
			getArtwork(uuid).then((blob) => {
				if (cancelled) return;
				if (objectUrl) URL.revokeObjectURL(objectUrl);
				objectUrl = null;
				if (blob) {
					objectUrl = URL.createObjectURL(blob);
					url = objectUrl;
				} else {
					url = remote;
				}
			});
		};
		load();
		// Reload when this item's artwork is replaced or removed.
		const off = onArtworkChange((changed) => {
			if (changed === uuid) load();
		});
		return () => {
			cancelled = true;
			off();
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
		<FolderArt kind="note" />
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
