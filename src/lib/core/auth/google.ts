/**
 * Sign in with Google via Google Identity Services. Produces an ID token that
 * the backend exchanges at POST /user/login.
 */
import { PUBLIC_GOOGLE_CLIENT_ID } from '$env/static/public';
import { getLocale } from '$lib/paraglide/runtime';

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
			s.src = `https://accounts.google.com/gsi/client?hl=${getLocale()}`;
			s.async = true;
			s.defer = true;
			s.onload = () => resolve();
			s.onerror = () => reject(new Error('Could not load Google Identity Services'));
			document.head.appendChild(s);
		});
	}
	return scriptPromise;
}

let tokenHandler: ((idToken: string) => void) | null = null;
let initialized = false;

/**
 * Render the Google button into `parent`, replacing any earlier one there.
 * `onToken` gets the ID token when the user completes the flow. Call it again
 * to restyle, e.g. when the colour scheme changes.
 */
export async function renderGoogleButton(
	parent: HTMLElement,
	onToken: (idToken: string) => void,
	scheme: 'light' | 'dark'
): Promise<void> {
	if (!googleConfigured) throw new Error('PUBLIC_GOOGLE_CLIENT_ID is not set');
	tokenHandler = onToken;
	await loadScript();
	const id = window.google!.accounts.id;
	if (!initialized) {
		id.initialize({
			client_id: PUBLIC_GOOGLE_CLIENT_ID,
			callback: (r) => tokenHandler?.(r.credential),
			ux_mode: 'popup'
		});
		initialized = true;
	}
	parent.replaceChildren();
	// Styled to pair with the Apple button: a pill, "Continue with", full width
	// (Google caps it at 400px), in the app's language. White on a dark page,
	// black on a light one, like Apple's.
	id.renderButton(parent, {
		theme: scheme === 'dark' ? 'outline' : 'filled_black',
		shape: 'pill',
		size: 'large',
		text: 'continue_with',
		width: Math.min(400, Math.round(parent.clientWidth)) || 320,
		locale: getLocale()
	});
}
