/**
 * Sign in with Google via Google Identity Services. Produces an ID token that
 * the backend exchanges at POST /user/login.
 */
import { PUBLIC_GOOGLE_CLIENT_ID } from '$env/static/public';

declare global {
	interface Window {
		google?: {
			accounts: {
				id: {
					initialize(config: {
						client_id: string;
						callback: (r: { credential: string }) => void;
						ux_mode?: 'popup' | 'redirect';
						auto_select?: boolean;
					}): void;
					renderButton(parent: HTMLElement, options: Record<string, unknown>): void;
					prompt(): void;
				};
			};
		};
	}
}

export const googleConfigured = !!PUBLIC_GOOGLE_CLIENT_ID;

let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
	if (window.google?.accounts?.id) return Promise.resolve();
	if (!scriptPromise) {
		scriptPromise = new Promise((resolve, reject) => {
			const s = document.createElement('script');
			s.src = 'https://accounts.google.com/gsi/client';
			s.async = true;
			s.defer = true;
			s.onload = () => resolve();
			s.onerror = () => reject(new Error('Could not load Google Identity Services'));
			document.head.appendChild(s);
		});
	}
	return scriptPromise;
}

/**
 * Render the Google button into `parent`. Resolves with the ID token when the
 * user completes the flow.
 */
export async function renderGoogleButton(
	parent: HTMLElement,
	onToken: (idToken: string) => void
): Promise<void> {
	if (!googleConfigured) throw new Error('PUBLIC_GOOGLE_CLIENT_ID is not set');
	await loadScript();
	const id = window.google!.accounts.id;
	id.initialize({
		client_id: PUBLIC_GOOGLE_CLIENT_ID,
		callback: (r) => onToken(r.credential),
		ux_mode: 'popup'
	});
	id.renderButton(parent, { theme: 'outline', size: 'large', width: 320, text: 'signin_with' });
}
