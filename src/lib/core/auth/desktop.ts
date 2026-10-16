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
	webLoginUrl,
	type HandoffPayload
} from './handoff';

export const browserSignInConfigured = !!PUBLIC_WEB_APP_URL;

export async function startBrowserSignIn(): Promise<void> {
	if (!browserSignInConfigured) throw new Error('PUBLIC_WEB_APP_URL is not set');
	const { openUrl } = await import('@tauri-apps/plugin-opener');
	await openUrl(webLoginUrl(PUBLIC_WEB_APP_URL, newHandoffState()));
}

/**
 * Deliver every valid handoff link to `onSession`: those arriving while the
 * app runs, and the one that launched it. Links with a state this app did
 * not issue are dropped.
 */
export async function listenForHandoff(
	onSession: (p: HandoffPayload) => void,
	onRejected?: () => void
): Promise<() => void> {
	if (!isTauri()) return () => undefined;
	const { onOpenUrl, getCurrent } = await import('@tauri-apps/plugin-deep-link');
	const handle = (urls: string[] | null) => {
		for (const u of urls ?? []) {
			const p = parseHandoffUrl(u);
			if (!p) continue;
			if (consumeHandoffState(p.state)) onSession(p);
			else onRejected?.();
		}
	};
	handle(await getCurrent());
	return onOpenUrl(handle);
}
