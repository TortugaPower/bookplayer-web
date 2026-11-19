import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomerInfo, Package } from '@revenuecat/purchases-js';

vi.mock('$env/static/public', () => ({ PUBLIC_REVENUECAT_API_KEY: 'rcb_sb_test' }));

// A fake SDK: one shared instance, as purchases-js keeps.
const sdk = vi.hoisted(() => {
	class PurchasesError extends Error {
		constructor(public errorCode: number) {
			super(`rc ${errorCode}`);
		}
	}
	const calls: string[] = [];
	let instance: Record<string, unknown> | undefined;
	let anon = 0;
	const make = (id: string) => {
		let user = id;
		const self = {
			getAppUserId: () => user,
			isAnonymous: () => user.startsWith('$RCAnonymousID:'),
			changeUser: vi.fn(async (next: string) => {
				calls.push(`change:${next}`);
				await new Promise((r) => setTimeout(r, 5));
				user = next;
			}),
			close: () => {
				calls.push('close');
				instance = undefined;
			},
			getCustomerInfo: vi.fn(),
			getOfferings: vi.fn(),
			purchase: vi.fn()
		};
		return self;
	};
	return {
		calls,
		get instance() {
			return instance;
		},
		PurchasesError,
		module: {
			ErrorCode: { UserCancelledError: 1 },
			PurchasesError,
			Purchases: {
				isConfigured: () => instance !== undefined,
				getSharedInstance: () => instance,
				configure: ({ appUserId }: { appUserId: string }) => {
					calls.push(`configure:${appUserId}`);
					instance = make(appUserId);
					return instance;
				},
				generateRevenueCatAnonymousAppUserId: () => `$RCAnonymousID:${++anon}`
			}
		}
	};
});
vi.mock('@revenuecat/purchases-js', () => sdk.module);

const rc = await import('./revenuecat');

/** A one-time product; its product id is the package id unless given. */
const pkg = (
	identifier: string,
	price: string,
	micros = 0,
	title = identifier,
	product = identifier
) =>
	({
		identifier,
		product: {
			identifier: product,
			title,
			productType: 'consumable',
			price: { formattedPrice: price, amountMicros: micros }
		}
	}) as unknown as Package;
/** A subscription billed every `number` `unit`s. */
const sub = (id: string, product: string, unit: string, price: string, number = 1) =>
	({
		identifier: id,
		product: {
			identifier: product,
			productType: 'subscription',
			period: { number, unit },
			price: { formattedPrice: price }
		}
	}) as unknown as Package;

const info = (over: Partial<CustomerInfo> = {}) =>
	({
		entitlements: { active: {}, all: {} },
		subscriptionsByProductIdentifier: {},
		managementURL: null,
		...over
	}) as unknown as CustomerInfo;

beforeEach(async () => {
	await rc.resetPurchases();
	sdk.calls.length = 0;
});

describe('the shared SDK', () => {
	it('configures once, then switches user only when the account changes', async () => {
		await rc.purchasesFor('a');
		await rc.purchasesFor('a');
		await rc.purchasesFor('b');
		expect(sdk.calls).toEqual(['configure:a', 'change:b']);
	});

	it('switches one user at a time', async () => {
		await rc.purchasesFor('a');
		const [x, y] = await Promise.all([rc.purchasesFor('b'), rc.purchasesFor('a')]);
		expect(x).toBe(y);
		expect(sdk.calls).toEqual(['configure:a', 'change:b', 'change:a']);
		expect((sdk.instance as { getAppUserId(): string }).getAppUserId()).toBe('a');
	});

	it('keeps one anonymous visitor, and leaves an account for a new one', async () => {
		await rc.purchasesForVisitor();
		await rc.purchasesForVisitor();
		await rc.purchasesFor('a');
		await rc.purchasesForVisitor();
		expect(sdk.calls).toEqual([
			expect.stringMatching(/^configure:\$RCAnonymousID:/),
			'change:a',
			expect.stringMatching(/^change:\$RCAnonymousID:/)
		]);
	});

	it('closes on sign-out, so the next use configures again', async () => {
		await rc.purchasesFor('a');
		await rc.resetPurchases();
		await rc.purchasesFor('b');
		expect(sdk.calls).toEqual(['configure:a', 'close', 'configure:b']);
	});
});

describe('entitlementsOf', () => {
	it('reads the store, renewal and the subscription’s own billing page', () => {
		const expires = new Date('2027-01-01T00:00:00Z');
		const list = rc.entitlementsOf(
			info({
				managementURL: 'https://fallback',
				entitlements: {
					all: {},
					active: {
						lite: {
							identifier: 'lite',
							store: 'rc_billing',
							expirationDate: expires,
							willRenew: false,
							productIdentifier: 'lite_m'
						},
						plus: {
							identifier: 'plus',
							store: 'rc_billing',
							expirationDate: null,
							willRenew: true,
							productIdentifier: 'tip_kind'
						}
					}
				} as unknown as CustomerInfo['entitlements'],
				subscriptionsByProductIdentifier: {
					lite_m: { managementURL: 'https://pay.rev.cat/lite' }
				} as unknown as CustomerInfo['subscriptionsByProductIdentifier']
			})
		);
		expect(list).toEqual([
			{
				id: 'lite',
				store: 'rc_billing',
				expiresAt: expires.getTime(),
				willRenew: false,
				managementUrl: 'https://pay.rev.cat/lite'
			},
			{
				id: 'plus',
				store: 'rc_billing',
				expiresAt: null,
				willRenew: true,
				managementUrl: 'https://fallback'
			}
		]);
	});
});

describe('where a plan is managed', () => {
	const ent = (store: string, managementUrl: string | null = null) => ({
		id: 'pro',
		store,
		expiresAt: null,
		willRenew: true,
		managementUrl
	});

	it('sends phone purchases to their store', () => {
		expect(rc.storePageOf(ent('app_store'))?.store).toBe('app');
		expect(rc.storePageOf(ent('mac_app_store'))?.store).toBe('app');
		expect(rc.storePageOf(ent('play_store'))?.url).toMatch(/^https:\/\/play\.google\.com\//);
		expect(rc.storePageOf(ent('rc_billing', 'https://pay.rev.cat/x'))).toBeNull();
	});

	it('treats web purchases with a billing page as manageable here', () => {
		expect(rc.isWebPurchase(ent('rc_billing', 'https://pay.rev.cat/x'))).toBe(true);
		expect(rc.isWebPurchase(ent('stripe', 'https://billing.stripe.com/x'))).toBe(true);
		expect(rc.isWebPurchase(ent('rc_billing'))).toBe(false);
		expect(rc.isWebPurchase(ent('promotional', 'https://x'))).toBe(false);
		expect(rc.isWebPurchase(ent('app_store', 'https://apps.apple.com/x'))).toBe(false);
	});
});

describe('catalog', () => {
	it('names plans by package id, else product id, and reads the period from the product', () => {
		const plans = rc.plansOf([
			sub('$rc_annual', 'bp_pro_yearly', 'year', '$29.99'),
			sub('$rc_monthly', 'bp_pro_monthly', 'month', '$2.99'),
			sub('lite_monthly', 'something', 'month', '$1.99'),
			sub('$rc_weekly', 'bp_pro_weekly', 'week', '$1'),
			sub('$rc_three_month', 'bp_pro_quarter', 'month', '$5', 3),
			sub('$rc_annual', 'bp_produce_yearly', 'year', '$9'),
			sub('pro_yearly', 'bp_pro_yearly_old', 'year', '$39.99'),
			pkg('pro_tip', '$1')
		]);
		expect(plans.map(({ code, interval, price }) => ({ code, interval, price }))).toEqual([
			{ code: 'pro', interval: 'year', price: '$29.99' },
			{ code: 'pro', interval: 'month', price: '$2.99' },
			{ code: 'lite', interval: 'month', price: '$1.99' }
		]);
	});

	it('orders tips cheapest first', () => {
		const tips = rc.tipsOf([
			pkg('tip_incredible', '$9.99', 9_990_000, 'Incredible tip'),
			pkg('tip_kind', '$1.99', 1_990_000, 'Kind tip')
		]);
		expect(tips.map((t) => [t.id, t.name, t.price])).toEqual([
			['tip_kind', 'Kind tip', '$1.99'],
			['tip_incredible', 'Incredible tip', '$9.99']
		]);
		expect(rc.tipsOf([sub('$rc_monthly', 'bp_pro_monthly', 'month', '$4.99')])).toEqual([]);
	});

	it('reads every offering, the current one first, each product once', async () => {
		const p = (await rc.purchasesForVisitor()) as unknown as {
			getOfferings: ReturnType<typeof vi.fn>;
		};
		const proMonthly = sub('$rc_monthly', 'bp_pro_monthly', 'month', '$4.99');
		const current = {
			availablePackages: [proMonthly, pkg('Kind', '$1.99', 1_990_000, 'Kind tip', 'bp_tip_kind')]
		};
		p.getOfferings.mockResolvedValue({
			current,
			all: {
				default: current,
				lite: { availablePackages: [sub('$rc_annual', 'bp_lite_yearly', 'year', '$19.99')] },
				old: { availablePackages: [sub('pro_monthly', 'bp_pro_monthly', 'month', '$9')] }
			}
		});
		expect((await rc.loadPlans(null)).map((x) => [x.code, x.interval, x.price])).toEqual([
			['pro', 'month', '$4.99'],
			['lite', 'year', '$19.99']
		]);
		expect((await rc.loadTips(null)).map((t) => [t.id, t.name])).toEqual([
			['bp_tip_kind', 'Kind tip']
		]);
	});
});

describe('buy', () => {
	const purchase = async () =>
		(await rc.purchasesFor('a')) as unknown as { purchase: ReturnType<typeof vi.fn> };

	it('buys for the account with its email and returns the entitlements', async () => {
		const p = await purchase();
		p.purchase.mockResolvedValue({ customerInfo: info() });
		expect(await rc.buy(pkg('pro_yearly', '$1'), { appUserId: 'a', email: 'a@b.c' })).toEqual([]);
		expect(p.purchase).toHaveBeenCalledWith(expect.objectContaining({ customerEmail: 'a@b.c' }));
	});

	it('skips RevenueCat’s success page, whose close reads as a cancel', async () => {
		const p = await purchase();
		p.purchase.mockResolvedValue({ customerInfo: info() });
		await rc.buy(pkg('pro_yearly', '$1'), null);
		expect(p.purchase).toHaveBeenCalledWith(expect.objectContaining({ skipSuccessPage: true }));
	});

	it('lets an Apple relay buyer type their own email', async () => {
		const p = await purchase();
		p.purchase.mockResolvedValue({ customerInfo: info() });
		await rc.buy(pkg('pro_yearly', '$1'), {
			appUserId: 'a',
			email: 'x1y2@PrivateRelay.AppleID.com'
		});
		expect(p.purchase.mock.calls.at(-1)?.[0].customerEmail).toBeUndefined();
	});

	it('is null when the buyer closes the checkout', async () => {
		const p = await purchase();
		p.purchase.mockRejectedValue(new sdk.PurchasesError(1));
		expect(await rc.buy(pkg('pro_yearly', '$1'), { appUserId: 'a', email: 'a@b.c' })).toBeNull();
	});

	it('rethrows any other failure', async () => {
		const p = await purchase();
		p.purchase.mockRejectedValue(new sdk.PurchasesError(2));
		await expect(
			rc.buy(pkg('pro_yearly', '$1'), { appUserId: 'a', email: 'a@b.c' })
		).rejects.toThrow('rc 2');
	});
});
