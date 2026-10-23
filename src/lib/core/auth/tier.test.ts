import { describe, expect, it } from 'vitest';
import { entitlementsFromSubscriber, tierFromEntitlements } from './tier';

const NOW = Date.parse('2026-10-22T00:00:00Z');

describe('entitlementsFromSubscriber', () => {
	it('reads the store and renewal from the subscription behind each entitlement', () => {
		const list = entitlementsFromSubscriber(
			{
				subscriber: {
					entitlements: {
						pro: { expires_date: '2027-10-22T00:00:00Z', product_identifier: 'price_pro' }
					},
					subscriptions: { price_pro: { store: 'stripe', unsubscribe_detected_at: null } }
				}
			},
			NOW
		);
		expect(list).toEqual([
			{ id: 'pro', store: 'stripe', expiresAt: Date.parse('2027-10-22T00:00:00Z'), willRenew: true }
		]);
	});

	it('marks a cancelled subscription as not renewing', () => {
		const [e] = entitlementsFromSubscriber(
			{
				subscriber: {
					entitlements: { lite: { expires_date: '2027-01-01T00:00:00Z', product_identifier: 'l' } },
					subscriptions: {
						l: { store: 'play_store', unsubscribe_detected_at: '2026-10-01T00:00:00Z' }
					}
				}
			},
			NOW
		);
		expect(e.store).toBe('play_store');
		expect(e.willRenew).toBe(false);
	});

	it('drops expired entitlements and keeps lifetime ones', () => {
		const list = entitlementsFromSubscriber(
			{
				subscriber: {
					entitlements: {
						pro: { expires_date: '2026-01-01T00:00:00Z' },
						plus: { expires_date: null }
					}
				}
			},
			NOW
		);
		expect(list.map((e) => e.id)).toEqual(['plus']);
		expect(list[0]).toMatchObject({ store: 'unknown', expiresAt: null, willRenew: false });
		expect(tierFromEntitlements(list.map((e) => e.id))).toBe('PLUS');
	});
});
