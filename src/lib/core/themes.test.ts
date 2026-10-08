import { describe, expect, it } from 'vitest';
import { THEMES, contrast, sectionBackground, usableTheme } from './themes';

describe('themes', () => {
	it('ships every theme from the phone apps, each with a light and a dark version', () => {
		expect(THEMES).toHaveLength(11);
		for (const t of THEMES) {
			expect(t.light.accent).toMatch(/^#[0-9A-F]{6}$/i);
			expect(t.dark.accent).toMatch(/^#[0-9A-F]{6}$/i);
			expect(t.light.systemBackground).not.toBe(t.dark.systemBackground);
		}
	});

	it('keeps the default palette from the color guidelines', () => {
		expect(THEMES[0].title).toBe('Default / Dark');
		expect(THEMES[0].light.accent).toBe('#3488D1');
		expect(THEMES[0].dark.accent).toBe('#459EEC');
	});

	it('falls back to the default for a locked theme without access', () => {
		const locked = THEMES.find((t) => t.locked)!;
		expect(usableTheme(locked.title, false).title).toBe('Default / Dark');
		expect(usableTheme(locked.title, true).title).toBe(locked.title);
	});

	it('gives every theme sections that stand out from the page', () => {
		for (const t of THEMES)
			for (const [p, dark] of [
				[t.light, false],
				[t.dark, true]
			] as const) {
				const step = contrast(p.systemBackground, sectionBackground(p, dark));
				expect(step, `${t.title} ${dark ? 'dark' : 'light'}`).toBeGreaterThan(dark ? 1.05 : 1.005);
			}
	});

	it('keeps the default theme on its own section colors', () => {
		expect(sectionBackground(THEMES[0].light, false)).toBe(
			THEMES[0].light.secondarySystemBackground
		);
		expect(sectionBackground(THEMES[0].dark, true)).toBe(THEMES[0].dark.secondarySystemBackground);
	});

	it('makes themes two-tone by default, with the two Default themes kept one-tone', () => {
		for (const t of THEMES) {
			if (t.title.startsWith('Default /')) {
				expect(t.twoTone).toBe(false);
				expect(t.dark.accent2).toBe(t.dark.accent);
				continue;
			}
			expect(t.twoTone, t.title).toBe(true);
			for (const p of [t.light, t.dark]) {
				expect(p.accent2).not.toBe(p.accent);
				// Readable on its own page, as controls need.
				expect(contrast(p.accent2, p.systemBackground), t.title).toBeGreaterThanOrEqual(3);
			}
		}
	});
});
