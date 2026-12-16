/**
 * Login orchestration. After any login: persist the account, resolve the tier
 * through RevenueCat (fallback: the login response), then start the first sync.
 */
import { authApi, type GoogleLoginResponse, type PasskeyLoginResponse } from '../api/auth';
import { clearDatabase } from '../db';
import { Tier, type Account } from '../types';
import { checkCode, registerPasskey, sendCode, signInWithPasskey } from './passkey';
import {
	clearAccount,
	clearToken,
	loadAccount,
	loadToken,
	saveAccount,
	storeToken
} from './session';
import { can, resolveTier } from './tier';
import { resetPurchases } from '../billing/revenuecat';
import { clearOutbox, clearQueues, wakeQueues } from '../sync/outbox';
import { cancelUploads } from '../sync/multipart';
import { requestIdentifiersSync, requestPreferences } from '../sync/engine';
import {
	forgetConfirmedServers,
	forgetServersSent as forgetSent
} from '../integrations/servers-sent';

/**
 * This device's media servers are sent again at the next refresh. On sign-out
 * the servers the account was seen to list are forgotten too.
 */
function forgetServersSent(signedOut = false): void {
	forgetSent();
	if (signedOut) forgetConfirmedServers();
}

/**
 * A plan change: drop what the new plan doesn't cover, as iOS does when sync
 * turns off (the next subscription's first sync re-registers what's missing),
 * and wake the queues for what it does.
 */
async function applyTierChange(tier: Tier): Promise<void> {
	if (!can.cloudSync(tier)) {
		cancelUploads();
		await clearOutbox();
		forgetServersSent();
	} else if (!can.upload(tier)) {
		cancelUploads();
		await clearQueues(['file']);
	}
	wakeQueues();
}

type Listener = (account: Account | null) => void;
const listeners = new Set<Listener>();
export function onAccountChange(l: Listener): () => void {
	listeners.add(l);
	return () => listeners.delete(l);
}
function notify(account: Account | null) {
	for (const l of listeners) l(account);
}

async function finishLogin(
	id: string,
	email: string,
	token: string,
	revenuecatId: string | null,
	fallbackTier: Tier
): Promise<Account> {
	await storeToken(token);
	const provisional: Account = { id, email, tier: fallbackTier, revenuecatId };
	await saveAccount(provisional);
	const tier = await resolveTier(revenuecatId ?? id, fallbackTier);
	const account: Account = { ...provisional, tier };
	await saveAccount(account);
	notify(account);
	wakeQueues();
	if (tier === Tier.LITE || tier === Tier.PRO) {
		void requestIdentifiersSync();
		void requestPreferences({ force: true });
		// The account's media servers, at hand for the first streamed book (imported
		// late: media-server code has no place in sign-in otherwise).
		void import('../integrations/server-sync')
			.then((s) => s.prefetchSavedServers())
			.catch((err) => console.warn('Could not fetch the saved media servers', err));
	}
	return account;
}

export const auth = {
	sendCode,
	checkCode,

	async registerWithPasskey(email: string, verificationToken: string): Promise<Account> {
		const r: PasskeyLoginResponse = await registerPasskey(email, verificationToken);
		return finishLogin(
			r.external_id ?? r.email,
			r.email,
			r.token,
			r.revenuecat_id ?? null,
			r.has_subscription ? Tier.PRO : Tier.FREE
		);
	},

	async signInWithPasskey(email: string): Promise<Account> {
		const r: PasskeyLoginResponse = await signInWithPasskey(email);
		return finishLogin(
			r.external_id ?? r.email,
			r.email,
			r.token,
			r.revenuecat_id ?? null,
			r.has_subscription ? Tier.PRO : Tier.FREE
		);
	},

	async signInWithGoogle(idToken: string): Promise<Account> {
		const r: GoogleLoginResponse = await authApi.googleLogin(idToken);
		// Account id is the Google credential id (the token's subject).
		const sub = decodeJwtSub(idToken) ?? r.email;
		return finishLogin(sub, r.email, r.token, r.revenuecat_id ?? null, Tier.FREE);
	},

	/** Apple identity tokens go to the same endpoint as Google's. */
	async signInWithApple(idToken: string): Promise<Account> {
		const r: GoogleLoginResponse = await authApi.googleLogin(idToken);
		const sub = decodeJwtSub(idToken) ?? r.email;
		return finishLogin(sub, r.email, r.token, r.revenuecat_id ?? null, Tier.FREE);
	},

	/** Finish a session handed over from the browser (desktop app). The tier comes from RevenueCat. */
	async completeHandoff(p: {
		token: string;
		id: string;
		email: string;
		revenuecatId: string | null;
	}): Promise<Account> {
		return finishLogin(p.id, p.email, p.token, p.revenuecatId, Tier.FREE);
	},

	/** Re-check entitlements for the signed-in account. */
	async refreshTier(): Promise<Account | null> {
		const account = await loadAccount();
		if (!account) return null;
		const tier = await resolveTier(account.revenuecatId ?? account.id, account.tier);
		if (tier !== account.tier) {
			const updated = { ...account, tier };
			await saveAccount(updated);
			await applyTierChange(tier);
			notify(updated);
			if (tier === Tier.LITE || tier === Tier.PRO) void requestIdentifiersSync();
			return updated;
		}
		return account;
	},

	async current(): Promise<Account | null> {
		const token = await loadToken();
		if (!token) {
			await clearAccount();
			return null;
		}
		return loadAccount();
	},

	/** Sign out: clear the token, account, outbox and cloud-only rows. Local files stay. */
	async logout(): Promise<void> {
		cancelUploads();
		clearToken();
		await clearAccount();
		await clearOutbox();
		forgetServersSent(true);
		// Signing out must finish even if the SDK can't be closed.
		await resetPurchases().catch((err) => console.warn('RevenueCat reset failed', err));
		notify(null);
		wakeQueues();
	},

	async deleteAccount(): Promise<void> {
		await authApi.deleteAccount();
		clearToken();
		await clearDatabase();
		// Signing out must finish even if the SDK can't be closed.
		await resetPurchases().catch((err) => console.warn('RevenueCat reset failed', err));
		notify(null);
	}
};

function decodeJwtSub(token: string): string | null {
	try {
		const payload = token.split('.')[1];
		const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
		return (JSON.parse(json) as { sub?: string }).sub ?? null;
	} catch {
		return null;
	}
}
