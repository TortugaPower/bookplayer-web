import { describe, expect, it } from 'vitest';
import { resumeAction, serverPlayIsNewer } from './last-played';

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

describe('resumeAction', () => {
	const here = { uuid: 'a', lastPlayDate: 1_762_700_000_400 };
	const newer = { uuid: 'a', lastPlayDate: 1_762_700_100_000 };

	it('reloads the book in the player at a newer position, even while playing', () => {
		expect(resumeAction(newer, here, true)).toBe('reload');
		expect(resumeAction(newer, here, false)).toBe('reload');
	});

	it('leaves the book alone when the server has our own play', () => {
		expect(resumeAction({ uuid: 'a', lastPlayDate: 1_762_700_000_000 }, here, false)).toBeNull();
	});

	it('switches to another book played more recently, only when nothing is playing', () => {
		const other = { uuid: 'b', lastPlayDate: 1_762_700_100_000 };
		expect(resumeAction(other, here, false)).toBe('switch');
		expect(resumeAction(other, here, true)).toBeNull();
		expect(resumeAction(other, null, false)).toBe('switch');
	});

	it('keeps our book when the other one was played earlier', () => {
		expect(resumeAction({ uuid: 'b', lastPlayDate: 1 }, here, false)).toBeNull();
	});
});
