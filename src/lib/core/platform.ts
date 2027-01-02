/** True when running inside the Tauri desktop shell. */
export function isTauri(): boolean {
	return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** True in Safari, in every browser on an iPhone or iPad, and in the Mac and Linux apps: all of them run on Safari's engine. */
export function isWebKit(): boolean {
	return /^Apple/.test(navigator.vendor);
}

/** True in a browser on an iPhone or iPad. Safari reports no touch screen on a Mac, not even on one that has it. */
export function isIOS(): boolean {
	return isWebKit() && navigator.maxTouchPoints > 1;
}

/**
 * Open a page outside the app, such as a billing or store subscriptions page:
 * the system browser on desktop, a new tab on the web. Only https: some of
 * these URLs come from RevenueCat's answers, never a `javascript:` one.
 */
export async function openExternal(url: string): Promise<void> {
	if (new URL(url).protocol !== 'https:') throw new Error('Refusing to open a non-https URL');
	if (isTauri()) {
		const { openUrl } = await import('@tauri-apps/plugin-opener');
		await openUrl(url);
	} else window.open(url, '_blank', 'noopener');
}
