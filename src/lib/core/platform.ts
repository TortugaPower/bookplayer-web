/** True when running inside the Tauri desktop shell. */
export function isTauri(): boolean {
	return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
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
