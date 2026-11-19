/**
 * RevenueCat Web Billing, the one place that owns the purchases-js SDK.
 * Plans and tips come from offerings, checkout is the SDK's own sheet, and
 * entitlements come from customer info, with no billing routes on our API.
 * RevenueCat's webhook still tells the API about every purchase.
 *
 * The SDK holds one app user at a time: the account's RevenueCat App User ID
 * (its external_id) when signed in, or a fresh anonymous id for a signed-out
 * tip. Sign-out closes it, so the next use configures it again.
 *
 * The catalog is every offering's packages, the current offering first, so
 * the dashboard can group them freely (one offering holds only one
 * `$rc_monthly`, so Lite and Pro usually live in different offerings):
 *   plans: subscriptions named `pro` or `lite` by package id or else product id
 *          (`lite_monthly`, `bp_pro_yearly`), billed every month or year
 *   tips:  one-time products, cheapest first
 */
import { PUBLIC_REVENUECAT_API_KEY } from '$env/static/public';
import type { CustomerInfo, Offerings, Package, Purchases } from '@revenuecat/purchases-js';

/** Only a Web Billing key (`rcb_`, `rcb_sb_` in sandbox) can sell on the web. */
export const webBillingConfigured = PUBLIC_REVENUECAT_API_KEY.startsWith('rcb_');

export type PlanCode = 'pro' | 'lite';

export interface Plan {
	code: PlanCode;
	interval: 'month' | 'year';
	/** Localized by the SDK, currency included. */
	price: string;
	rcPackage: Package;
}

export interface Tip {
	id: string;
	name: string;
	price: string;
	/** Micro-units, for ordering. */
	amountMicros: number;
	rcPackage: Package;
}

/** An active entitlement and where it was bought. */
export interface Entitlement {
	id: string;
	/** RevenueCat's store name: `rc_billing`, `stripe`, `app_store`, `play_store`, `promotional`… */
	store: string;
	expiresAt: number | null;
	/** False once the customer cancelled; the entitlement then runs to `expiresAt`. */
	willRenew: boolean;
	/** Where the customer manages it, when RevenueCat knows one. */
	managementUrl: string | null;
}

const sdk = () => import('@revenuecat/purchases-js');
/** Whether the SDK was ever loaded, so sign-out doesn't load it just to close it. */
let loaded = false;

// Switching users is async and the SDK holds one user: one switch at a time.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
	const next = queue.then(fn, fn);
	queue = next.catch(() => {});
	return next;
}

async function instanceFor(appUserId: () => string, keep?: (p: Purchases) => boolean) {
	const { Purchases } = await sdk();
	loaded = true;
	if (!Purchases.isConfigured())
		return Purchases.configure({ apiKey: PUBLIC_REVENUECAT_API_KEY, appUserId: appUserId() });
	const p = Purchases.getSharedInstance();
	if (!keep?.(p)) await p.changeUser(appUserId());
	return p;
}

/** The SDK, configured for this account (switching to it if another was in use). */
export function purchasesFor(appUserId: string): Promise<Purchases> {
	return serial(() =>
		instanceFor(
			() => appUserId,
			(p) => p.getAppUserId() === appUserId
		)
	);
}

/** The SDK for a signed-out visitor: an anonymous app user, kept for the page's life. */
export function purchasesForVisitor(): Promise<Purchases> {
	return serial(async () => {
		const { Purchases } = await sdk();
		return instanceFor(
			() => Purchases.generateRevenueCatAnonymousAppUserId(),
			(p) => p.isAnonymous()
		);
	});
}

/** Sign-out: forget the user. purchases-js has no logOut, so close the instance. */
export function resetPurchases(): Promise<void> {
	if (!loaded) return Promise.resolve();
	return serial(async () => {
		const { Purchases } = await sdk();
		if (Purchases.isConfigured()) Purchases.getSharedInstance().close();
	});
}

/** The active entitlements in a customer info. */
export function entitlementsOf(info: CustomerInfo): Entitlement[] {
	return Object.values(info.entitlements.active).map((e) => ({
		id: e.identifier,
		store: e.store,
		expiresAt: e.expirationDate?.getTime() ?? null,
		willRenew: e.willRenew,
		managementUrl:
			info.subscriptionsByProductIdentifier[e.productIdentifier]?.managementURL ??
			info.managementURL ??
			null
	}));
}

/** A phone store's own subscriptions page, for plans bought in the apps. */
export interface StorePage {
	store: 'app' | 'play';
	url: string;
}

const APPLE: StorePage = { store: 'app', url: 'https://apps.apple.com/account/subscriptions' };
const STORE_PAGES: Record<string, StorePage> = {
	app_store: APPLE,
	mac_app_store: APPLE,
	play_store: { store: 'play', url: 'https://play.google.com/store/account/subscriptions' }
};

/** Where to manage a plan bought in the App Store or Google Play; null for anything else. */
export function storePageOf(e: Entitlement): StorePage | null {
	return STORE_PAGES[e.store] ?? null;
}

/** Bought on the web through RevenueCat, so its billing page (managementUrl) manages it. */
export function isWebPurchase(e: Entitlement): boolean {
	return !!e.managementUrl && (e.store === 'rc_billing' || e.store === 'stripe');
}

export async function activeEntitlements(appUserId: string): Promise<Entitlement[]> {
	const p = await purchasesFor(appUserId);
	return entitlementsOf(await p.getCustomerInfo());
}

/** `pro` or `lite` as a whole word in an id: `pro_yearly`, `bp_lite_monthly`. */
const PLAN_WORD = /(?:^|[_.-])(pro|lite)(?:[_.-]|$)/i;

function planCode(rcPackage: Package): PlanCode | null {
	const match =
		PLAN_WORD.exec(rcPackage.identifier) ?? PLAN_WORD.exec(rcPackage.product.identifier);
	return match ? (match[1].toLowerCase() as PlanCode) : null;
}

// ProductType is an enum in a module loaded on demand: compare its string value.
const isSubscription = (p: Package) => (p.product.productType as string) === 'subscription';

/** Every package on sale, the current offering's first, each product once. */
export function catalogOf(offerings: Offerings): Package[] {
	const all = [offerings.current, ...Object.values(offerings.all)].flatMap(
		(o) => o?.availablePackages ?? []
	);
	const seen = new Set<string>();
	return all.filter((p) => !seen.has(p.product.identifier) && seen.add(p.product.identifier));
}

/** The plans in a package list: Lite or Pro, billed every month or every year, each once. */
export function plansOf(packages: Package[]): Plan[] {
	const seen = new Set<string>();
	return packages.flatMap((rcPackage) => {
		const code = planCode(rcPackage);
		const period = rcPackage.product.period;
		if (!code || !isSubscription(rcPackage) || period?.number !== 1) return [];
		if (period.unit !== 'month' && period.unit !== 'year') return [];
		if (seen.has(`${code}:${period.unit}`)) return [];
		seen.add(`${code}:${period.unit}`);
		return [
			{
				code,
				interval: period.unit,
				price: rcPackage.product.price.formattedPrice,
				rcPackage
			} satisfies Plan
		];
	});
}

/** The tips in a package list: its one-time products, cheapest first. */
export function tipsOf(packages: Package[]): Tip[] {
	return packages
		.filter((p) => !isSubscription(p))
		.map((rcPackage) => ({
			id: rcPackage.product.identifier,
			name: rcPackage.product.title,
			price: rcPackage.product.price.formattedPrice,
			amountMicros: rcPackage.product.price.amountMicros,
			rcPackage
		}))
		.sort((a, b) => a.amountMicros - b.amountMicros);
}

async function catalog(appUserId: string | null): Promise<Package[]> {
	if (!webBillingConfigured) return [];
	const p = appUserId ? await purchasesFor(appUserId) : await purchasesForVisitor();
	return catalogOf(await p.getOfferings());
}

export async function loadPlans(appUserId: string | null): Promise<Plan[]> {
	return plansOf(await catalog(appUserId));
}

export async function loadTips(appUserId: string | null): Promise<Tip[]> {
	return tipsOf(await catalog(appUserId));
}

/**
 * Apple's Hide My Email relay only forwards mail from sender domains registered
 * on our developer account, and RevenueCat's isn't, so receipts sent there
 * would never arrive.
 */
export function isAppleRelay(email: string): boolean {
	return email.trim().toLowerCase().endsWith('@privaterelay.appleid.com');
}

/**
 * Buy a package: RevenueCat's checkout sheet over the page. Signed in, it
 * buys for the account, and the email is filled in, except an Apple relay
 * address: the buyer types where receipts should go. Resolves with the
 * customer's entitlements after the purchase, or null if they closed it.
 *
 * RevenueCat's success page is skipped: closing it (its X, or Back) goes
 * through the same handler as a cancel, so a paid purchase would read as
 * closed. Our own dialogs thank and welcome the buyer instead.
 */
export async function buy(
	rcPackage: Package,
	buyer: { appUserId: string; email: string } | null
): Promise<Entitlement[] | null> {
	const p = buyer ? await purchasesFor(buyer.appUserId) : await purchasesForVisitor();
	const { ErrorCode, PurchasesError } = await sdk();
	try {
		const { customerInfo } = await p.purchase({
			rcPackage,
			customerEmail: buyer && !isAppleRelay(buyer.email) ? buyer.email : undefined,
			selectedLocale: navigator.language,
			skipSuccessPage: true
		});
		return entitlementsOf(customerInfo);
	} catch (err) {
		if (err instanceof PurchasesError && err.errorCode === ErrorCode.UserCancelledError)
			return null;
		throw err;
	}
}
