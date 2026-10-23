/**
 * The upgrade dialog, opened from any locked feature. `from` decides the
 * reason shown and which plan starts selected; `step` lets a checkout return
 * reopen it where the purchase left off.
 */
import type { PlanCode } from '$lib/core/api/billing';

export type UpgradeFrom = 'account' | 'themes' | 'stream' | 'cloud';

class UpgradeState {
	open = $state(false);
	from = $state<UpgradeFrom>('account');
	plan = $state<PlanCode>('pro');
	/** Back from Stripe Checkout: confirm the purchase instead of showing plans. */
	returning = $state(false);
}

export const upgrade = new UpgradeState();

export function openUpgrade(from: UpgradeFrom, plan?: PlanCode) {
	upgrade.from = from;
	upgrade.plan = plan ?? (from === 'stream' ? 'lite' : 'pro');
	upgrade.returning = false;
	upgrade.open = true;
}

/** Reopen on the confirmation step after Stripe sends the customer back. */
export function resumeUpgrade(plan: PlanCode) {
	upgrade.plan = plan;
	upgrade.returning = true;
	upgrade.open = true;
}

/** Query parameters that open the dialog, so a plain link (a toast action) can. */
export const UPGRADE_PARAM = 'upgrade';
export const UPGRADE_FROM_PARAM = 'from';
export const CHECKOUT_PARAM = 'checkout';

export function upgradeHref(path: string, from: UpgradeFrom, plan?: PlanCode): string {
	const code = plan ?? (from === 'stream' ? 'lite' : 'pro');
	return `${path}?${UPGRADE_PARAM}=${code}&${UPGRADE_FROM_PARAM}=${from}`;
}
