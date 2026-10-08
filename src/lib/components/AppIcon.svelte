<script lang="ts">
	/**
	 * The BookPlayer app icon: the same rounded tile as the browser tab, the
	 * install icon and the desktop app (design/app-icon.png, cropped to its
	 * tile). One image everywhere, so the mark is the same proportion at any size.
	 */
	import icon from '$lib/assets/app-icon.png';

	let { size = 32, shadow = false }: { size?: number; shadow?: boolean } = $props();
</script>

<img class="app-icon" class:shadow src={icon} alt="" width={size} height={size} />

<style>
	.app-icon {
		display: block;
		flex: none;
	}
	/* Follows the tile's rounded shape (its corners are transparent). */
	.shadow {
		filter: drop-shadow(0 16px 30px rgba(135, 160, 186, 0.35));
	}
</style>
