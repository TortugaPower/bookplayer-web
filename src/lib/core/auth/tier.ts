/**
 * Tier resolution. On the phones the tier comes from RevenueCat entitlements:
 * `pro` gives PRO, else `lite` gives LITE, else `plus` gives PLUS, else FREE.
 * The web reads the same entitlements through RevenueCat Web Billing when a
 * Web Billing key is configured; otherwise the passkey login's
 * `has_subscription` decides.
 */
import { Tier } from '../types';
import { activeEntitlements, webBillingConfigured, type Entitlement } from '../billing/revenuecat';

export type { Entitlement };

export function tierFromEntitlements(active: Iterable<string>): Tier {
	const set = new Set(active);
	if (set.has('pro')) return Tier.PRO;
	if (set.has('lite')) return Tier.LITE;
	if (set.has('plus')) return Tier.PLUS;
	return Tier.FREE;
}

export async function resolveTier(appUserId: string, fallback: Tier): Promise<Tier> {
	if (!webBillingConfigured) return fallback;
	try {
		return tierFromEntitlements((await activeEntitlements(appUserId)).map((e) => e.id));
	} catch (err) {
		console.warn('RevenueCat lookup failed, keeping fallback tier', err);
		return fallback;
	}
}

/** The entitlement behind the current plan (pro over lite over plus), or null. */
export function currentPlan(list: Entitlement[]): Entitlement | null {
	for (const id of ['pro', 'lite', 'plus']) {
		const e = list.find((x) => x.id === id);
		if (e) return e;
	}
	return null;
}

export async function currentSubscription(appUserId: string): Promise<Entitlement | null> {
	if (!webBillingConfigured) return null;
	try {
		return currentPlan(await activeEntitlements(appUserId));
	} catch (err) {
		console.warn('RevenueCat lookup failed', err);
		return null;
	}
}

/** Capability gates from the tier table. */
/**
 * False: the themes marked `locked` in Themes.json need Plus (any tip), Lite
 * or Pro. True makes every theme free on any tier.
 */
export const ALL_THEMES_UNLOCKED = false;

export const can = {
	cloudSync: (t: Tier) => t === Tier.LITE || t === Tier.PRO,
	streamCloud: (t: Tier) => t === Tier.LITE || t === Tier.PRO,
	upload: (t: Tier) => t === Tier.PRO,
	themes: (t: Tier) => ALL_THEMES_UNLOCKED || t !== Tier.FREE
};
