import { PUBLIC_WEB_APP_URL } from '$env/static/public';

/** True when running inside the Tauri desktop shell. */
export function isTauri(): boolean {
	return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** Open a page outside the app: the system browser on desktop, a navigation on the web. */
export async function openExternal(url: string): Promise<void> {
	if (isTauri()) {
		const { openUrl } = await import('@tauri-apps/plugin-opener');
		await openUrl(url);
	} else location.assign(url);
}

/**
 * Where Stripe sends people back: this origin on the web, the hosted web app
 * from the desktop app, whose own origin (tauri://localhost) Stripe can't open.
 */
export function webReturnBase(): string {
	if (!isTauri()) return location.origin;
	if (!PUBLIC_WEB_APP_URL) throw new Error('PUBLIC_WEB_APP_URL is not set');
	return PUBLIC_WEB_APP_URL.replace(/\/+$/, '');
}
