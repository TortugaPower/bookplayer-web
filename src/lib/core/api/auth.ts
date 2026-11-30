import { http } from './client';

export interface PasskeyLoginResponse {
	email: string;
	token: string;
	external_id?: string;
	has_subscription?: boolean;
	revenuecat_id?: string | null;
}

export interface GoogleLoginResponse {
	email: string;
	token: string;
	revenuecat_id?: string | null;
}

export interface RegisterOptions {
	challenge: string;
	user_id: string;
	rp_id: string;
	rp_name: string;
	timeout?: number;
	user_name: string;
	user_display_name: string;
	exclude_credentials?: { type: string; id: string; transports?: string[] }[];
}

export interface AuthOptions {
	challenge: string;
	timeout?: number;
	rp_id: string;
	allow_credentials?: { type: string; id: string; transports?: string[] }[];
}

export const authApi = {
	sendVerification: (email: string) =>
		http.post<{ success: boolean; expires_in?: number; message?: string }>(
			'/passkey/verify-email/send',
			{ email },
			{ auth: false }
		),

	checkVerification: (email: string, code: string) =>
		http.post<{ verified: boolean; verification_token?: string; message?: string }>(
			'/passkey/verify-email/check',
			{ email, code },
			{ auth: false }
		),

	/**
	 * Without a verification token the call is signed in: the server then binds the passkey
	 * to the caller's own account and skips email verification (adding a passkey).
	 */
	registerOptions: (email: string, verification_token: string | null, device_name: string) =>
		http.post<RegisterOptions>(
			'/passkey/register/options',
			verification_token ? { email, verification_token, device_name } : { email, device_name },
			{ auth: !verification_token }
		),

	registerVerify: (
		body: {
			email: string;
			credential_id: string;
			response: { attestation_object: string; client_data_json: string; transports: string[] };
			device_name: string;
		},
		signedIn = false
	) => http.post<PasskeyLoginResponse>('/passkey/register/verify', body, { auth: signedIn }),

	authOptions: (email: string) =>
		http.post<AuthOptions>('/passkey/auth/options', { email }, { auth: false }),

	authVerify: (body: {
		credential_id: string;
		response: {
			client_data_json: string;
			authenticator_data: string;
			signature: string;
			user_handle: string | null;
		};
	}) => http.post<PasskeyLoginResponse>('/passkey/auth/verify', body, { auth: false }),

	googleLogin: (idToken: string) =>
		http.post<GoogleLoginResponse>('/user/login', { token_id: idToken }, { auth: false }),

	deleteAccount: () => http.delete<{ message?: string }>('/user/delete'),

	listPasskeys: () =>
		http
			.get<{ passkeys?: { id_passkey: string; device_name: string; created_at: string }[] }>(
				'/passkey/credentials'
			)
			.then((r) => r.passkeys ?? []),

	deletePasskey: (id: string) =>
		http.delete<unknown>(`/passkey/credentials/${encodeURIComponent(id)}`)
};
