<script lang="ts">
	const paths: Record<string, string> = {
		play: 'M8 5v14l11-7z',
		pause: 'M6 5h4v14H6zm8 0h4v14h-4z',
		rewind:
			'M12 5V1L7 6l5 5V7c3.3 0 6 2.7 6 6s-2.7 6-6 6-6-2.7-6-6H4c0 4.4 3.6 8 8 8s8-3.6 8-8-3.6-8-8-8z',
		forward:
			'M12 5V1l5 5-5 5V7c-3.3 0-6 2.7-6 6s2.7 6 6 6 6-2.7 6-6h2c0 4.4-3.6 8-8 8s-8-3.6-8-8 3.6-8 8-8z',
		prev: 'M6 6h2v12H6zm3.5 6 8.5 6V6z',
		next: 'M6 18l8.5-6L6 6v12zM16 6h2v12h-2z',
		speed:
			'M20.4 8.6l-1.4 1.4a7 7 0 1 1-2.5-2.5l1.4-1.4A9 9 0 1 0 21 12h-2a7 7 0 0 1-.6-3.4zM11 13a1.5 1.5 0 0 0 2.1 0l5.4-7.8-7.8 5.4A1.5 1.5 0 0 0 11 13z',
		sleep: 'M12 3a9 9 0 1 0 9 9c0-.5 0-.9-.1-1.3A7 7 0 0 1 12.3 3.1 9 9 0 0 0 12 3z',
		list: 'M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z',
		bookmark: 'M6 3h12v18l-6-4-6 4z',
		bookmarkAdd: 'M6 3h12v18l-6-4-6 4zm5 4v3H8v2h3v3h2v-3h3v-2h-3V7z',
		folder: 'M4 5h6l2 2h8v12H4z',
		back: 'M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z',
		more: 'M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
		search:
			'M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 5L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
		settings:
			'M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3H9l-.4 2.7a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L4.6 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1L9 21h6l.4-2.7a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5zM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z',
		// Material's tune: sliders, for the player's own controls (the gear is the Settings tab).
		tune: 'M3 17v2h6v-2zM3 5v2h10V5zm10 16v-2h8v-2h-8v-2h-2v6zM7 9v2H3v2h4v2h2V9zm14 4v-2H11v2zm-6-4h2V7h4V5h-4V3h-2z',
		heart:
			'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54z',
		account: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-3.3 0-8 1.7-8 5v1h16v-1c0-3.3-4.7-5-8-5z',
		library:
			'M4 6H2v14c0 1.1.9 2 2 2h14v-2H4zm16-4H8a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2z',
		upload: 'M9 16h6v-6h4l-7-7-7 7h4zm-4 2h14v2H5z',
		// Material's create-new-folder, with the + moved to the folder's center.
		folderAdd:
			'M20 6h-8l-2-2H4c-1.11 0-1.99.89-1.99 2L2 18c0 1.11.89 2 2 2h16c1.11 0 2-.89 2-2V8c0-1.11-.89-2-2-2zm-4 8h-3v3h-2v-3h-3v-2h3V9h2v3h3v2z',
		download: 'M19 9h-4V3H9v6H5l7 7zM5 18v2h14v-2z',
		plug: 'M16 7V3h-2v4h-4V3H8v4H7a1 1 0 0 0-1 1v4a6 6 0 0 0 5 5.9V22h2v-4.1a6 6 0 0 0 5-5.9V8a1 1 0 0 0-1-1h-1z',
		lock: 'M18 8h-1V6A5 5 0 0 0 7 6v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zM9 6a3 3 0 0 1 6 0v2H9zm3 11a2 2 0 1 1 0-4 2 2 0 0 1 0 4z',
		check: 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z',
		close:
			'M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z',
		cloud: 'M19.4 10a7.5 7.5 0 0 0-14-2A6 6 0 0 0 6 20h13a5 5 0 0 0 .4-10z',
		refresh:
			'M17.7 6.3A8 8 0 0 0 4.3 10H6.4a6 6 0 0 1 9.9-2.3L14 10h6V4zM6.3 17.7A8 8 0 0 0 19.7 14h-2.1a6 6 0 0 1-9.9 2.3L10 14H4v6z',
		volume:
			'M3 9v6h4l5 5V4L7 9zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z',
		chevron: 'M8.6 16.6 13.2 12 8.6 7.4 10 6l6 6-6 6z',
		plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
		trash: 'M6 7h12l-1 14H7zm3-4h6l1 2h4v2H4V5h4z',
		pencil:
			'M3 17.2V21h3.8L17.8 9.9l-3.7-3.7zm17.7-10.2a1 1 0 0 0 0-1.4l-2.3-2.3a1 1 0 0 0-1.4 0l-1.8 1.8 3.7 3.7z',
		arrowRight: 'M4 11h12.2l-5.6-5.6L12 4l8 8-8 8-1.4-1.4 5.6-5.6H4z',
		checkCircle: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-2 15-5-5 1.4-1.4L10 14.2l7.6-7.6L19 8z',
		circle: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zm0-2a10 10 0 1 1 0 20 10 10 0 0 1 0-20z',
		bookmarkOutline: 'M6 3h12v18l-6-4-6 4zm2 2v12.3l4-2.7 4 2.7V5z',
		logout: 'M10 17l1.4-1.4L8.8 13H20v-2H8.8l2.6-2.6L10 7l-5 5zM4 3h8v2H6v14h6v2H4z',
		film: 'M4 6a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v3.5l4-2.5v10l-4-2.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zm2 0v12h9V6z',
		pip: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm0 2v10h14V7zm7 4h6v5h-6z',
		expand:
			'M14 4h6v6h-2V7.4l-6.3 6.3-1.4-1.4L16.6 6H14zM4 20v-6h2v2.6l6.3-6.3 1.4 1.4L7.4 18H10v2z',
		fullscreen: 'M3 3h6v2H5v4H3zm12 0h6v6h-2V5h-4zM3 15h2v4h4v2H3zm16 0h2v6h-6v-2h4z',
		collapse:
			'M4 10h6V4H8v2.6L1.7.3.3 1.7 6.6 8H4zm16 4h-6v6h2v-2.6l6.3 6.3 1.4-1.4L17.4 16H20zM20 10V8h-2.6l6.3-6.3L22.3.3 16 6.6V4h-2v6zM4 14v2h2.6L.3 22.3l1.4 1.4L8 17.4V20h2v-6z',
		queue: 'M3 5h12v2H3zm0 6h12v2H3zm0 6h8v2H3zm14-6 5 3-5 3z',
		drag: 'M9 4a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM9 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM9 16a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4z'
	};

	let {
		name,
		size = 24,
		label
	}: { name: keyof typeof paths | string; size?: number; label?: string } = $props();
</script>

<svg
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="currentColor"
	aria-hidden={label ? undefined : 'true'}
	role={label ? 'img' : undefined}
	aria-label={label}
>
	<path d={paths[name] ?? ''} />
</svg>
