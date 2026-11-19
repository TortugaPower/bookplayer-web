/**
 * The upgrade dialog, opened from any locked feature. `from` decides the
 * reason shown and which plan starts selected.
 */
import type { PlanCode } from '$lib/core/billing/revenuecat';

export type UpgradeFrom = 'account' | 'themes' | 'stream' | 'cloud';

class UpgradeState {
	open = $state(false);
	from = $state<UpgradeFrom>('account');
	plan = $state<PlanCode>('pro');
}

export const upgrade = new UpgradeState();

export function openUpgrade(from: UpgradeFrom, plan?: PlanCode) {
	upgrade.from = from;
	upgrade.plan = plan ?? (from === 'stream' ? 'lite' : 'pro');
	upgrade.open = true;
}

/** Query parameters that open the dialog, so a plain link (a toast action) can. */
export const UPGRADE_PARAM = 'upgrade';
export const UPGRADE_FROM_PARAM = 'from';

export function upgradeHref(path: string, from: UpgradeFrom, plan?: PlanCode): string {
	const code = plan ?? (from === 'stream' ? 'lite' : 'pro');
	return `${path}?${UPGRADE_PARAM}=${code}&${UPGRADE_FROM_PARAM}=${from}`;
}
