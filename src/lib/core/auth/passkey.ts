/**
 * Email + passkey registration and sign-in over the six passkey endpoints.
 * The option and verify payloads map straight onto navigator.credentials.
 */
import { authApi, type PasskeyLoginResponse } from '../api/auth';
import { b64urlToBytes, bytesToB64url, deviceName } from './webauthn';

export async function sendCode(email: string): Promise<void> {
	await authApi.sendVerification(email);
}

export async function checkCode(email: string, code: string): Promise<string> {
	const r = await authApi.checkVerification(email, code);
	if (!r.verified || !r.verification_token) throw new Error(r.message ?? 'Code not verified');
	return r.verification_token;
}

export async function registerPasskey(
	email: string,
	verificationToken: string
): Promise<PasskeyLoginResponse> {
	const name = deviceName();
	const opts = await authApi.registerOptions(email, verificationToken, name);
	const credential = (await navigator.credentials.create({
		publicKey: {
			challenge: b64urlToBytes(opts.challenge) as BufferSource,
			rp: { id: opts.rp_id, name: opts.rp_name },
			user: {
				id: b64urlToBytes(opts.user_id) as BufferSource,
				name: opts.user_name,
				displayName: opts.user_display_name
			},
			pubKeyCredParams: [
				{ type: 'public-key', alg: -7 },
				{ type: 'public-key', alg: -257 }
			],
			timeout: opts.timeout ?? 60_000,
			excludeCredentials: (opts.exclude_credentials ?? []).map((c) => ({
				type: 'public-key' as const,
				id: b64urlToBytes(c.id) as BufferSource,
				transports: c.transports as AuthenticatorTransport[] | undefined
			})),
			authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
			attestation: 'none'
		}
	})) as PublicKeyCredential | null;
	if (!credential) throw new Error('Passkey creation was cancelled');
	const response = credential.response as AuthenticatorAttestationResponse;
	const transports = typeof response.getTransports === 'function' ? response.getTransports() : [];
	return authApi.registerVerify({
		email,
		credential_id: credential.id,
		response: {
			attestation_object: bytesToB64url(response.attestationObject),
			client_data_json: bytesToB64url(response.clientDataJSON),
			transports
		},
		device_name: name
	});
}

export async function signInWithPasskey(email: string): Promise<PasskeyLoginResponse> {
	const opts = await authApi.authOptions(email);
	const credential = (await navigator.credentials.get({
		publicKey: {
			challenge: b64urlToBytes(opts.challenge) as BufferSource,
			rpId: opts.rp_id,
			timeout: opts.timeout ?? 60_000,
			allowCredentials: (opts.allow_credentials ?? []).map((c) => ({
				type: 'public-key' as const,
				id: b64urlToBytes(c.id) as BufferSource,
				transports: c.transports as AuthenticatorTransport[] | undefined
			})),
			userVerification: 'preferred'
		}
	})) as PublicKeyCredential | null;
	if (!credential) throw new Error('Passkey sign-in was cancelled');
	const response = credential.response as AuthenticatorAssertionResponse;
	return authApi.authVerify({
		credential_id: credential.id,
		response: {
			client_data_json: bytesToB64url(response.clientDataJSON),
			authenticator_data: bytesToB64url(response.authenticatorData),
			signature: bytesToB64url(response.signature),
			user_handle: response.userHandle ? bytesToB64url(response.userHandle) : null
		}
	});
}
