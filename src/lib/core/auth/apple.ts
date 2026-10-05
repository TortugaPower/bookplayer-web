/**
 * Sign in with Apple via Apple's JS SDK (popup flow). Produces an identity
 * token that the backend exchanges at POST /user/login as `token_id`, the
 * same endpoint Google uses.
 */
import { PUBLIC_APPLE_CLIENT_ID, PUBLIC_APPLE_REDIRECT_URI } from '$env/static/public';

interface AppleSignInResponse {
	authorization: { id_token: string; code: string; state?: string };
	user?: { email?: string; name?: { firstName?: string; lastName?: string } };
}

declare global {
	interface Window {
		AppleID?: {
			auth: {
				init(config: {
					clientId: string;
					scope: string;
					redirectURI: string;
					state?: string;
					usePopup: boolean;
				}): void;
				signIn(): Promise<AppleSignInResponse>;
			};
		};
	}
}

export const appleConfigured = !!PUBLIC_APPLE_CLIENT_ID;

let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
	if (window.AppleID?.auth) return Promise.resolve();
	if (!scriptPromise) {
		scriptPromise = new Promise((resolve, reject) => {
			const s = document.createElement('script');
			s.src =
				'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js';
			s.async = true;
			s.onload = () => resolve();
			s.onerror = () => reject(new Error('Could not load Sign in with Apple'));
			document.head.appendChild(s);
		});
	}
	return scriptPromise;
}

/** Open Apple's popup and resolve with the identity token. */
export async function signInWithApplePopup(): Promise<{ idToken: string; email?: string }> {
	if (!appleConfigured) throw new Error('PUBLIC_APPLE_CLIENT_ID is not set');
	await loadScript();
	window.AppleID!.auth.init({
		clientId: PUBLIC_APPLE_CLIENT_ID,
		scope: 'email',
		redirectURI: PUBLIC_APPLE_REDIRECT_URI || window.location.origin,
		state: 'bookplayer-web',
		usePopup: true
	});
	const r = await window.AppleID!.auth.signIn();
	return { idToken: r.authorization.id_token, email: r.user?.email };
}
