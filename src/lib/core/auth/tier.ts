/**
 * Tier resolution. On the phones the tier comes from RevenueCat entitlements:
 * `pro` gives PRO, else `lite` gives LITE, else `plus` gives PLUS, else FREE.
 * The web uses RevenueCat Web Billing with the same entitlement ids when an API
 * key is configured; otherwise the passkey login's `has_subscription` decides.
 */
import { PUBLIC_REVENUECAT_API_KEY } from '$env/static/public';
import { Tier } from '../types';
import { appFetch } from '../net';

export const revenueCatConfigured = !!PUBLIC_REVENUECAT_API_KEY;

export function tierFromEntitlements(active: Iterable<string>): Tier {
	const set = new Set(active);
	if (set.has('pro')) return Tier.PRO;
	if (set.has('lite')) return Tier.LITE;
	if (set.has('plus')) return Tier.PLUS;
	return Tier.FREE;
}

/**
 * Read the customer's active entitlements. A Web Billing key (`rcb_`) goes
 * through the RevenueCat web SDK; any other public app key (Stripe `strp_`,
 * `appl_`, `goog_`) reads the customer through RevenueCat's REST API.
 */
async function activeEntitlements(appUserId: string): Promise<string[]> {
	if (PUBLIC_REVENUECAT_API_KEY.startsWith('rcb_')) {
		const { Purchases } = await import('@revenuecat/purchases-js');
		const purchases = Purchases.isConfigured()
			? Purchases.getSharedInstance()
			: Purchases.configure({ apiKey: PUBLIC_REVENUECAT_API_KEY, appUserId });
		if (purchases.getAppUserId() !== appUserId) await purchases.changeUser(appUserId);
		const info = await purchases.getCustomerInfo();
		return Object.keys(info.entitlements.active);
	}
	const res = await appFetch(
		`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(appUserId)}`,
		{
			headers: { Authorization: `Bearer ${PUBLIC_REVENUECAT_API_KEY}`, Accept: 'application/json' }
		}
	);
	if (!res.ok) throw new Error(`RevenueCat HTTP ${res.status}`);
	const body = (await res.json()) as {
		subscriber?: { entitlements?: Record<string, { expires_date: string | null }> };
	};
	const now = Date.now();
	return Object.entries(body.subscriber?.entitlements ?? {})
		.filter(([, e]) => e.expires_date === null || Date.parse(e.expires_date) > now)
		.map(([name]) => name);
}

export async function resolveTier(appUserId: string, fallback: Tier): Promise<Tier> {
	if (!revenueCatConfigured) return fallback;
	try {
		return tierFromEntitlements(await activeEntitlements(appUserId));
	} catch (err) {
		console.warn('RevenueCat lookup failed, keeping fallback tier', err);
		return fallback;
	}
}

/** Capability gates from the tier table. */
/**
 * Every theme is free for now, on any tier. Set to false to lock the themes
 * marked `locked` in Themes.json again (they then need Plus, Lite or Pro).
 */
export const ALL_THEMES_UNLOCKED = true;

export const can = {
	cloudSync: (t: Tier) => t === Tier.LITE || t === Tier.PRO,
	streamCloud: (t: Tier) => t === Tier.LITE || t === Tier.PRO,
	upload: (t: Tier) => t === Tier.PRO,
	themes: (t: Tier) => ALL_THEMES_UNLOCKED || t !== Tier.FREE
};
