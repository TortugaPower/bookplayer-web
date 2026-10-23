import { beforeEach, describe, expect, it, vi } from 'vitest';

const http = { get: vi.fn(), post: vi.fn() };
vi.mock('./client', async (orig) => ({
	...(await orig<typeof import('./client')>()),
	http
}));

const { billingApi } = await import('./billing');
const { ApiError } = await import('./client');

describe('billingApi', () => {
	beforeEach(() => {
		http.get.mockReset();
		http.post.mockReset();
	});

	it('keeps only plans it can sell: a known code, a price and an interval', async () => {
		http.get.mockResolvedValue({
			plans: [
				{
					price_id: 'price_p',
					plan_code: 'pro',
					name: 'Pro',
					amount: 4.99,
					currency: 'usd',
					interval: 'year'
				},
				{ price_id: 'price_l', plan_code: 'lite', amount: 1.99, interval: 'year' },
				{ price_id: 'price_x', plan_code: 'business', amount: 9, interval: 'year' },
				{ plan_code: 'pro', amount: 4.99, interval: 'year' },
				{ price_id: 'price_w', plan_code: 'pro', amount: 1, interval: 'week' }
			]
		});
		const plans = await billingApi.plans();
		expect(plans).toEqual([
			{
				priceId: 'price_p',
				code: 'pro',
				name: 'Pro',
				amount: 4.99,
				currency: 'USD',
				interval: 'year'
			},
			{
				priceId: 'price_l',
				code: 'lite',
				name: 'lite',
				amount: 1.99,
				currency: 'USD',
				interval: 'year'
			}
		]);
	});

	it('refuses a plan change the server did not confirm', async () => {
		http.post.mockResolvedValue('<!doctype html>');
		await expect(billingApi.changePlan('price_p')).rejects.toThrow();
	});

	it('treats an undeployed preview route as unavailable, not as free', async () => {
		http.post.mockRejectedValue(new ApiError(404, null, 'Not found', null));
		expect(await billingApi.previewChange('price_p')).toBeNull();
		http.post.mockRejectedValue(new ApiError(404, 'NO_SUBSCRIPTION', 'No subscription', null));
		await expect(billingApi.previewChange('price_p')).rejects.toThrow('No subscription');
	});

	it('reads the amount due from a preview', async () => {
		http.post.mockResolvedValue({
			effective: 'now',
			currency: 'usd',
			amount_due: 2.4,
			total: 2.4,
			lines: [{ description: 'Pro', amount: 4.99 }]
		});
		const p = await billingApi.previewChange('price_p');
		expect(p).toMatchObject({ effective: 'now', amountDue: 2.4, currency: 'USD' });
	});
});
