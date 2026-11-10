import { describe, expect, it } from 'vitest';
import { serverPlayIsNewer } from './last-played';

describe('serverPlayIsNewer', () => {
	it('takes the server book when nothing is loaded', () => {
		expect(serverPlayIsNewer({ lastPlayDate: 1 }, null)).toBe(true);
	});

	it('ignores our own save coming back rounded to the second', () => {
		const local = 1_762_700_000_400;
		const echoed = Math.round(local / 1000) * 1000;
		expect(serverPlayIsNewer({ lastPlayDate: echoed }, { lastPlayDate: local })).toBe(false);
		const later = 1_762_700_000_600;
		const echoedUp = Math.round(later / 1000) * 1000;
		expect(echoedUp).toBeGreaterThan(later);
		expect(serverPlayIsNewer({ lastPlayDate: echoedUp }, { lastPlayDate: later })).toBe(false);
	});

	it('takes a play at least a second newer', () => {
		expect(
			serverPlayIsNewer({ lastPlayDate: 1_762_700_002_000 }, { lastPlayDate: 1_762_700_000_400 })
		).toBe(true);
	});
});
