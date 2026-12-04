/**
 * Desktop app only: open the hosted login page in the system browser and
 * accept the session it hands back through `bookplayer://auth?...`.
 */
import { PUBLIC_WEB_APP_URL } from '$env/static/public';
import { isTauri } from '../platform';
import {
	consumeHandoffState,
	newHandoffState,
	parseHandoffUrl,
	takeHandoffNext,
	webAddPasskeyUrl,
	webLoginUrl,
	type HandoffPayload
} from './handoff';

export const browserSignInConfigured = !!PUBLIC_WEB_APP_URL;

/** `next`: the same-origin path to open here once the browser hands the session back. */
export async function startBrowserSignIn(next: string | null = null): Promise<void> {
	if (!browserSignInConfigured) throw new Error('PUBLIC_WEB_APP_URL is not set');
	const { openUrl } = await import('@tauri-apps/plugin-opener');
	await openUrl(webLoginUrl(PUBLIC_WEB_APP_URL, newHandoffState(next)));
}

/** Add a passkey in the browser, on the web account page, for the account this app uses. */
export async function addPasskeyInBrowser(accountId: string): Promise<void> {
	if (!browserSignInConfigured) throw new Error('PUBLIC_WEB_APP_URL is not set');
	const { openUrl } = await import('@tauri-apps/plugin-opener');
	await openUrl(webAddPasskeyUrl(PUBLIC_WEB_APP_URL, accountId));
}

/**
 * Deliver every valid handoff link to `onSession`: those arriving while the
 * app runs, and the one that launched it. Links with a state this app did
 * not issue are dropped. `next` is where the sign-in was headed, if anywhere.
 */
export async function listenForHandoff(
	onSession: (p: HandoffPayload, next: string | null) => void,
	onRejected?: () => void
): Promise<() => void> {
	if (!isTauri()) return () => undefined;
	const { onOpenUrl, getCurrent } = await import('@tauri-apps/plugin-deep-link');
	const handle = (urls: string[] | null) => {
		for (const u of urls ?? []) {
			const p = parseHandoffUrl(u);
			if (!p) continue;
			if (consumeHandoffState(p.state)) onSession(p, takeHandoffNext());
			else onRejected?.();
		}
	};
	handle(await getCurrent());
	return onOpenUrl(handle);
}
