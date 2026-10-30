import { describe, expect, it, vi } from 'vitest';
import type { Entitlement } from '../billing/revenuecat';

vi.mock('$env/static/public', () => ({ PUBLIC_REVENUECAT_API_KEY: '' }));
const { currentPlan, resolveTier, tierFromEntitlements } = await import('./tier');

const ent = (id: string): Entitlement => ({
	id,
	store: 'rc_billing',
	expiresAt: null,
	willRenew: true,
	managementUrl: null
});

describe('tierFromEntitlements', () => {
	it('ranks pro over lite over plus', () => {
		expect(tierFromEntitlements(['plus', 'lite', 'pro'])).toBe('PRO');
		expect(tierFromEntitlements(['plus', 'lite'])).toBe('LITE');
		expect(tierFromEntitlements(['plus'])).toBe('PLUS');
		expect(tierFromEntitlements([])).toBe('FREE');
	});
});

describe('currentPlan', () => {
	it('picks the entitlement behind the tier', () => {
		expect(currentPlan([ent('plus'), ent('lite')])?.id).toBe('lite');
		expect(currentPlan([ent('other')])).toBeNull();
	});
});

describe('resolveTier', () => {
	it('keeps the login tier without a Web Billing key', async () => {
		expect(await resolveTier('rc-1', 'LITE' as never)).toBe('LITE');
	});
});
