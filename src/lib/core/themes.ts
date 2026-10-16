/**
 * Themes, in the same shape as the phone apps' theme JSON. Each theme carries a
 * light and a dark palette; the active palette is written to CSS custom
 * properties on the document root.
 */
import themesJson from './themes.json';
import { SECOND_TONES } from './two-tone';

export interface Palette {
	primary: string;
	secondary: string;
	accent: string;
	separator: string;
	systemBackground: string;
	secondarySystemBackground: string;
	tertiarySystemBackground: string;
	systemGroupedBackground: string;
	systemFill: string;
	secondarySystemFill: string;
	tertiarySystemFill: string;
	quaternarySystemFill: string;
	/** Second tone: playback and progress. Equals `accent` in a one-tone theme. */
	accent2: string;
}

export interface Theme {
	title: string;
	light: Palette;
	dark: Palette;
	locked: boolean;
	/** False when the theme uses its accent for both tones. */
	twoTone: boolean;
}

export const SUCCESS = '#61E28D';
export const ERROR = '#FF554C';

/** One theme as the phone apps' Themes.json stores it: hex without `#`, light and dark keys. */
type ThemeJson = { title: string; locked: boolean } & Record<string, string | boolean>;

const KEYS: (keyof Palette)[] = [
	'primary',
	'secondary',
	'accent',
	'separator',
	'systemBackground',
	'secondarySystemBackground',
	'tertiarySystemBackground',
	'systemGroupedBackground',
	'systemFill',
	'secondarySystemFill',
	'tertiarySystemFill',
	'quaternarySystemFill',
	'accent2'
];

function palette(t: ThemeJson, variant: 'light' | 'dark'): Palette {
	const out = {} as Palette;
	for (const k of KEYS) {
		if (k === 'accent2') continue;
		const hex = t[`${variant}${k[0].toUpperCase()}${k.slice(1)}Hex`];
		out[k] = `#${String(hex)}`;
	}
	out.accent2 = SECOND_TONES[t.title]?.[variant] ?? out.accent;
	return out;
}

/** Every theme the iOS and Android apps ship, from their Themes.json (copied verbatim). */
export const THEMES: Theme[] = (themesJson as ThemeJson[]).map((t) => ({
	title: t.title,
	light: palette(t, 'light'),
	dark: palette(t, 'dark'),
	locked: t.locked,
	twoTone: !!SECOND_TONES[t.title]
}));

export function themeByTitle(title: string): Theme {
	return THEMES.find((t) => t.title === title) ?? THEMES[0];
}

/** The theme to show: a locked theme falls back to the default when the account can't use it. */
export function usableTheme(title: string, unlocked: boolean): Theme {
	const theme = themeByTitle(title);
	return theme.locked && !unlocked ? THEMES[0] : theme;
}

function luminance(hex: string): number {
	const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
	const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

/**
 * The color of sections and cards. Several phone themes use the page color
 * for sections too (Blue Marine, Rose Blush, Pure Black); the web has no
 * table cells to separate them, so those fall back to the theme's grouped
 * color. Dark mode has no shadow to help, so it needs a clearer step.
 */
export function sectionBackground(p: Palette, dark: boolean): string {
	const step = contrast(p.systemBackground, p.secondarySystemBackground);
	return step < (dark ? 1.05 : 1.005) ? p.systemGroupedBackground : p.secondarySystemBackground;
}

/** Write a palette to the root element as CSS custom properties. */
export function applyPalette(p: Palette, dark: boolean): void {
	const root = document.documentElement;
	const set = (k: string, v: string) => root.style.setProperty(k, v);
	set('--primary', p.primary);
	set('--secondary', p.secondary);
	set('--accent', p.accent);
	set('--separator', p.separator);
	set('--system-background', p.systemBackground);
	set('--secondary-system-background', p.secondarySystemBackground);
	set('--tertiary-system-background', p.tertiarySystemBackground);
	set('--system-grouped-background', p.systemGroupedBackground);
	set('--system-fill', p.systemFill);
	set('--secondary-system-fill', p.secondarySystemFill);
	set('--tertiary-system-fill', p.tertiarySystemFill);
	set('--quaternary-system-fill', p.quaternarySystemFill);
	set('--bg-elev', sectionBackground(p, dark));
	set('--accent-2', p.accent2);
	// Icons on the second tone: white unless it is too light for white to read.
	set('--accent-2-fg', contrast(p.accent2, '#FFFFFF') >= 3 ? '#FFFFFF' : '#1B1B1F');
	root.style.colorScheme = dark ? 'dark' : 'light';
	root.dataset.scheme = dark ? 'dark' : 'light';
}
