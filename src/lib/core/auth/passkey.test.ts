import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Which calls carry the session token decides which account a new passkey is bound to:
// sign-up is signed out and proves the email with a code; adding to an account is signed
// in and sends no code (the server rejects one for an existing email).
const post = vi.fn();
vi.mock('../api/client', () => ({ http: { post } }));

const { addPasskeyToAccount, registerPasskey } = await import('./passkey');

const OPTIONS = {
	challenge: 'AAAA',
	user_id: 'AQID',
	rp_id: 'web.example.app',
	rp_name: 'BookPlayer',
	user_name: 'account@example.com',
	user_display_name: 'account@example.com'
};

beforeEach(() => {
	post.mockImplementation((path: string) =>
		Promise.resolve(path === '/passkey/register/options' ? OPTIONS : { token: 't', email: 'e' })
	);
	vi.stubGlobal('navigator', {
		userAgent:
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
		credentials: {
			create: () =>
				Promise.resolve({
					id: 'cred-1',
					response: {
						attestationObject: new Uint8Array([1]).buffer,
						clientDataJSON: new Uint8Array([2]).buffer,
						getTransports: () => ['internal']
					}
				})
		}
	});
});

afterEach(() => {
	post.mockReset();
	vi.unstubAllGlobals();
});

function call(path: string) {
	const found = post.mock.calls.find(([p]) => p === path);
	expect(found).toBeDefined();
	const [, body, opts] = found!;
	return { body, opts };
}

describe('passkey registration', () => {
	it('signs a new account up signed out, with the verification token', async () => {
		await registerPasskey('new@example.com', 'verified-token');

		const options = call('/passkey/register/options');
		expect(options.body).toEqual({
			email: 'new@example.com',
			verification_token: 'verified-token',
			device_name: 'Chrome on Mac'
		});
		expect(options.opts).toEqual({ auth: false });

		const verify = call('/passkey/register/verify');
		expect(verify.body.email).toBe('new@example.com');
		expect(verify.opts).toEqual({ auth: false });
	});

	it('adds to the signed-in account with the session token and no verification token', async () => {
		await addPasskeyToAccount('typed@example.com');

		const options = call('/passkey/register/options');
		expect(options.body).toEqual({ email: 'typed@example.com', device_name: 'Chrome on Mac' });
		expect(options.body).not.toHaveProperty('verification_token');
		expect(options.opts).toEqual({ auth: true });

		const verify = call('/passkey/register/verify');
		// the account email the server bound the challenge to, not the one passed in
		expect(verify.body.email).toBe(OPTIONS.user_name);
		expect(verify.body.credential_id).toBe('cred-1');
		expect(verify.opts).toEqual({ auth: true });
	});
});
