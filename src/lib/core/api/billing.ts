/**
 * Web subscriptions: Stripe Checkout through the backend, the same way the
 * Facturita web app does it. The Stripe secret key never reaches the browser;
 * the backend creates the sessions and sets `client_reference_id` to the
 * RevenueCat App User ID, so RevenueCat's Stripe app attaches the subscription
 * to the same customer the phone apps use.
 *
 *   GET  /billing/plans                → { plans: [{ price_id, plan_code, name, amount, currency, interval }] }
 *   POST /billing/checkout             { price_id, success_url, cancel_url } → { url, session_id }
 *   POST /billing/change-plan          { price_id } → { plan_code, effective, effective_at }
 *   POST /billing/change-plan/preview  { price_id } → the same, plus the money
 *   GET  /billing/portal?return_url=   → { url }
 *   GET  /billing/tips                 → { tips: [{ price_id, tip_code, name, amount, currency }] }
 *   POST /billing/tip                  { price_id, success_url, cancel_url } → { url, session_id }
 *
 * Checkout opens a subscription and is refused (409 ALREADY_SUBSCRIBED) for a
 * subscriber; moving Lite to Pro goes through change-plan. A tip is a one-time
 * payment; signed in, the backend links it to the account, whose RevenueCat
 * `plus` entitlement the tier then reads.
 */
import { ApiError, http } from './client';

export type PlanCode = 'pro' | 'lite';

export interface BillingPlan {
	priceId: string;
	code: PlanCode;
	name: string;
	/** Major units. */
	amount: number;
	currency: string;
	interval: 'month' | 'year';
}

export interface TipOption {
	priceId: string;
	code: string;
	name: string;
	/** Major units. */
	amount: number;
	currency: string;
}

export interface PlanChange {
	planCode: string | null;
	/** `now` = prorated and charged today. `period_end` = scheduled. */
	effective: 'now' | 'period_end';
	effectiveAt: string | null;
}

export interface PlanChangePreview extends PlanChange {
	currency: string;
	lines: { description: string; amount: number }[];
	total: number;
	/** What is charged today. */
	amountDue: number;
}

/** Error codes the UI branches on. */
export const BillingError = {
	ALREADY_SUBSCRIBED: 'ALREADY_SUBSCRIBED',
	ALREADY_ON_PLAN: 'ALREADY_ON_PLAN',
	NO_SUBSCRIPTION: 'NO_SUBSCRIPTION',
	/** Bought in the App Store or Google Play: managed there, never here. */
	NO_CUSTOMER: 'BILLING_NO_CUSTOMER',
	PRICE_INVALID: 'PRICE_INVALID',
	UNAVAILABLE: 'BILLING_UNAVAILABLE'
} as const;

export function isBillingError(err: unknown, code: string): boolean {
	return err instanceof ApiError && err.code === code;
}

type Raw = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function toPlan(r: Raw): BillingPlan | null {
	const code = str(r.plan_code);
	const interval = str(r.interval);
	const priceId = str(r.price_id);
	const amount = num(r.amount);
	if ((code !== 'pro' && code !== 'lite') || !priceId || amount === null) return null;
	if (interval !== 'month' && interval !== 'year') return null;
	return {
		priceId,
		code,
		name: str(r.name) ?? code,
		amount,
		currency: (str(r.currency) ?? 'USD').toUpperCase(),
		interval
	};
}

function toTip(r: Raw): TipOption | null {
	const priceId = str(r.price_id);
	const amount = num(r.amount);
	if (!priceId || amount === null) return null;
	const code = str(r.tip_code) ?? priceId;
	return {
		priceId,
		code,
		name: str(r.name) ?? code,
		amount,
		currency: (str(r.currency) ?? 'USD').toUpperCase()
	};
}

function toChange(r: Raw): PlanChange {
	const effective = str(r.effective);
	// The field is the whole answer: an SPA fallback page must not read as success.
	if (effective !== 'now' && effective !== 'period_end')
		throw new Error('The server did not confirm the plan change.');
	return {
		planCode: str(r.plan_code),
		effective,
		effectiveAt: str(r.effective_at)
	};
}

export const billingApi = {
	async plans(): Promise<BillingPlan[]> {
		const r = await http.get<Raw>('/billing/plans', { auth: false });
		const rows = Array.isArray(r?.plans) ? (r.plans as Raw[]) : [];
		return rows.map(toPlan).filter((p): p is BillingPlan => p !== null);
	},

	async checkout(priceId: string, successUrl: string, cancelUrl: string): Promise<string> {
		const r = await http.post<Raw>('/billing/checkout', {
			price_id: priceId,
			success_url: successUrl,
			cancel_url: cancelUrl
		});
		const url = str(r?.url);
		if (!url) throw new Error('The server did not return a checkout page.');
		return url;
	},

	/** The tip amounts, cheapest first. */
	async tips(): Promise<TipOption[]> {
		const r = await http.get<Raw>('/billing/tips', { auth: false });
		const rows = Array.isArray(r?.tips) ? (r.tips as Raw[]) : [];
		return rows
			.map(toTip)
			.filter((t): t is TipOption => t !== null)
			.sort((a, b) => a.amount - b.amount);
	},

	/** A Stripe Checkout page for one tip. The session token goes along when there is one. */
	async tip(priceId: string, successUrl: string, cancelUrl: string): Promise<string> {
		const r = await http.post<Raw>('/billing/tip', {
			price_id: priceId,
			success_url: successUrl,
			cancel_url: cancelUrl
		});
		const url = str(r?.url);
		if (!url) throw new Error('The server did not return a checkout page.');
		return url;
	},

	async previewChange(priceId: string): Promise<PlanChangePreview | null> {
		let r: Raw;
		try {
			r = await http.post<Raw>('/billing/change-plan/preview', { price_id: priceId });
		} catch (err) {
			// A bare 404 means the route is not deployed: show the rule in words instead.
			if (err instanceof ApiError && err.status === 404 && !err.code) return null;
			throw err;
		}
		if (!r || typeof r !== 'object') return null;
		const due = num(r.amount_due) ?? num(r.total);
		if (due === null) return null;
		return {
			...toChange(r),
			currency: (str(r.currency) ?? 'USD').toUpperCase(),
			lines: (Array.isArray(r.lines) ? (r.lines as Raw[]) : []).map((l) => ({
				description: str(l.description) ?? '',
				amount: num(l.amount) ?? 0
			})),
			total: num(r.total) ?? due,
			amountDue: due
		};
	},

	async changePlan(priceId: string): Promise<PlanChange> {
		return toChange(await http.post<Raw>('/billing/change-plan', { price_id: priceId }));
	},

	async portal(returnUrl: string): Promise<string> {
		const r = await http.get<Raw>('/billing/portal', { query: { return_url: returnUrl } });
		const url = str(r?.url);
		if (!url) throw new Error('The server did not return a billing page.');
		return url;
	}
};

export function formatPrice(amount: number, currency: string): string {
	return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);
}
