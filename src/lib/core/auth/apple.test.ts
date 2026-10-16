import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/static/public', () => ({
	PUBLIC_APPLE_CLIENT_ID: 'com.example.service',
	PUBLIC_APPLE_REDIRECT_URI: 'https://web.example.app/login'
}));

const { signInWithApplePopup, AppleSignInCancelled } = await import('./apple');

function fakeApple(signIn: () => Promise<unknown>) {
	(globalThis as unknown as { window: unknown }).window = {
		AppleID: { auth: { init: () => undefined, signIn } },
		location: { origin: 'https://web.example.app' }
	};
}

describe('Sign in with Apple errors', () => {
	beforeEach(() => vi.restoreAllMocks());

	it('treats a closed popup as a cancel, not an error', async () => {
		fakeApple(() => Promise.reject({ error: 'popup_closed_by_user' }));
		await expect(signInWithApplePopup()).rejects.toBeInstanceOf(AppleSignInCancelled);
	});

	it("turns Apple's error objects into readable messages", async () => {
		fakeApple(() => Promise.reject({ error: 'invalid_client' }));
		const err = await signInWithApplePopup().catch((e: Error) => e);
		expect(err).not.toBeInstanceOf(AppleSignInCancelled);
		expect((err as Error).message).toBe('invalid_client');
	});
});
