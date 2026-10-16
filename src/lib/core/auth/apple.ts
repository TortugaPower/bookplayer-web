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

/** The person closed Apple's popup or cancelled: not an error worth showing. */
export class AppleSignInCancelled extends Error {
	constructor(code: string) {
		super(code);
		this.name = 'AppleSignInCancelled';
	}
}

const CANCEL_CODES = /popup_closed_by_user|user_cancelled_authorize|user_trigger_new_signin_flow/;

/** Apple's SDK rejects with a plain `{ error: "<code>" }` object, not an Error. */
function appleErrorCode(err: unknown): string {
	if (err && typeof err === 'object' && 'error' in err) return String(err.error);
	return err instanceof Error ? err.message : String(err);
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
	let r: AppleSignInResponse;
	try {
		r = await window.AppleID!.auth.signIn();
	} catch (err) {
		const code = appleErrorCode(err);
		throw CANCEL_CODES.test(code) ? new AppleSignInCancelled(code) : new Error(code);
	}
	return { idToken: r.authorization.id_token, email: r.user?.email };
}
