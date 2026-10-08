<script lang="ts">
	/**
	 * The BookPlayer app icon (design/app-icon.png): the mark on a transparent
	 * background, cropped to its edges so it fills its size. The same artwork
	 * as the browser tab, the install icons and the desktop app.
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
	/* Follows the mark's shape (its background is transparent). */
	.shadow {
		filter: drop-shadow(0 16px 30px rgba(135, 160, 186, 0.35));
	}
</style>
