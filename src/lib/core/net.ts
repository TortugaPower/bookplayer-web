/**
 * Network access shared by the API client, presigned uploads and RevenueCat.
 *
 * In the browser this is plain `fetch`. In the desktop app requests go
 * through Tauri's HTTP plugin, which sends them from the native side: the app
 * runs from its own origin (`tauri://localhost`), and browser cross-origin
 * rules would otherwise require every server to allow it.
 */
import { PUBLIC_WEB_APP_URL } from '$env/static/public';
import { isTauri } from './platform';

type Fetch = typeof globalThis.fetch;
let nativeFetch: Promise<Fetch> | null = null;

export async function appFetch(input: string, init?: RequestInit): Promise<Response> {
	if (!isTauri()) return fetch(input, init);
	if (!nativeFetch)
		nativeFetch = import('@tauri-apps/plugin-http').then((m) => m.fetch as unknown as Fetch);
	return (await nativeFetch)(input, init);
}

/**
 * Resolve the API base. A relative base such as `/api/v1` only works on the
 * dev server that proxies it; the desktop app resolves it against
 * `PUBLIC_WEB_APP_URL`, so that must be a dev server too. The hosted web app has
 * no `/api` proxy: release builds use the full API URL.
 */
export function resolveApiBase(base: string): string {
	const trimmed = base.replace(/\/$/, '');
	if (!trimmed.startsWith('/')) return trimmed;
	if (isTauri() && PUBLIC_WEB_APP_URL) return PUBLIC_WEB_APP_URL.replace(/\/+$/, '') + trimmed;
	return trimmed;
}
