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

/** An active entitlement and where it was bought. */
export interface Entitlement {
	id: string;
	/** RevenueCat's store name: `stripe`, `app_store`, `play_store`, `rc_billing`, `promotional`… */
	store: string;
	expiresAt: number | null;
	/** False once the customer cancelled; the entitlement then runs to `expiresAt`. */
	willRenew: boolean;
}

export interface SubscriberBody {
	subscriber?: {
		entitlements?: Record<string, { expires_date: string | null; product_identifier?: string }>;
		subscriptions?: Record<string, { store?: string; unsubscribe_detected_at?: string | null }>;
	};
}

/** The active entitlements in a REST `GET /subscribers` answer. */
export function entitlementsFromSubscriber(body: SubscriberBody, now: number): Entitlement[] {
	const subs = body.subscriber?.subscriptions ?? {};
	return Object.entries(body.subscriber?.entitlements ?? {})
		.filter(([, e]) => e.expires_date === null || Date.parse(e.expires_date) > now)
		.map(([id, e]) => {
			const sub = e.product_identifier ? subs[e.product_identifier] : undefined;
			return {
				id,
				store: sub?.store ?? 'unknown',
				expiresAt: e.expires_date ? Date.parse(e.expires_date) : null,
				// A lifetime grant has no expiry and nothing to renew or cancel.
				willRenew: e.expires_date !== null && !sub?.unsubscribe_detected_at
			};
		});
}

/**
 * Read the customer's active entitlements. A Web Billing key (`rcb_`) goes
 * through the RevenueCat web SDK; any other public app key (Stripe `strp_`,
 * `appl_`, `goog_`) reads the customer through RevenueCat's REST API.
 */
async function activeEntitlements(appUserId: string): Promise<Entitlement[]> {
	if (PUBLIC_REVENUECAT_API_KEY.startsWith('rcb_')) {
		const { Purchases } = await import('@revenuecat/purchases-js');
		const purchases = Purchases.isConfigured()
			? Purchases.getSharedInstance()
			: Purchases.configure({ apiKey: PUBLIC_REVENUECAT_API_KEY, appUserId });
		if (purchases.getAppUserId() !== appUserId) await purchases.changeUser(appUserId);
		const info = await purchases.getCustomerInfo();
		return Object.values(info.entitlements.active).map((e) => ({
			id: e.identifier,
			store: e.store,
			expiresAt: e.expirationDate?.getTime() ?? null,
			willRenew: e.willRenew
		}));
	}
	const res = await appFetch(
		`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(appUserId)}`,
		{
			headers: { Authorization: `Bearer ${PUBLIC_REVENUECAT_API_KEY}`, Accept: 'application/json' }
		}
	);
	if (!res.ok) throw new Error(`RevenueCat HTTP ${res.status}`);
	return entitlementsFromSubscriber((await res.json()) as SubscriberBody, Date.now());
}

export async function resolveTier(appUserId: string, fallback: Tier): Promise<Tier> {
	if (!revenueCatConfigured) return fallback;
	try {
		return tierFromEntitlements((await activeEntitlements(appUserId)).map((e) => e.id));
	} catch (err) {
		console.warn('RevenueCat lookup failed, keeping fallback tier', err);
		return fallback;
	}
}

/** The entitlement behind the current plan (pro over lite over plus), or null. */
export async function currentSubscription(appUserId: string): Promise<Entitlement | null> {
	if (!revenueCatConfigured) return null;
	try {
		const list = await activeEntitlements(appUserId);
		for (const id of ['pro', 'lite', 'plus']) {
			const e = list.find((x) => x.id === id);
			if (e) return e;
		}
	} catch (err) {
		console.warn('RevenueCat lookup failed', err);
	}
	return null;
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
