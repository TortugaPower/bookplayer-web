/**
 * Themes, in the same shape as the phone apps' theme JSON. Each theme carries a
 * light and a dark palette; the active palette is written to CSS custom
 * properties on the document root.
 */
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
}

export interface Theme {
	title: string;
	light: Palette;
	dark: Palette;
	locked: boolean;
}

export const SUCCESS = '#61E28D';
export const ERROR = '#FF554C';

const defaultLight: Palette = {
	primary: '#242320',
	secondary: '#8F8E95',
	accent: '#3488D1',
	separator: '#DCDCDC',
	systemBackground: '#FAFAFA',
	secondarySystemBackground: '#FCFBFC',
	tertiarySystemBackground: '#E8E7E9',
	systemGroupedBackground: '#EFEEF0',
	systemFill: '#87A0BA',
	secondarySystemFill: '#ACAAB1',
	tertiarySystemFill: '#3488D1',
	quaternarySystemFill: '#3488D1'
};

const defaultDark: Palette = {
	primary: '#FAFBFC',
	secondary: '#8F8E94',
	accent: '#459EEC',
	separator: '#434448',
	systemBackground: '#202225',
	secondarySystemBackground: '#111113',
	tertiarySystemBackground: '#333538',
	systemGroupedBackground: '#2C2D30',
	systemFill: '#647E98',
	secondarySystemFill: '#707176',
	tertiarySystemFill: '#459EEC',
	quaternarySystemFill: '#459EEC'
};

export const THEMES: Theme[] = [
	{ title: 'Default / Dark', light: defaultLight, dark: defaultDark, locked: false },
	{
		title: 'Default / Pure Black',
		light: defaultLight,
		dark: {
			...defaultDark,
			systemBackground: '#000000',
			secondarySystemBackground: '#0B0B0C',
			tertiarySystemBackground: '#1C1C1E',
			systemGroupedBackground: '#141416',
			separator: '#2C2C2E'
		},
		locked: false
	}
];

export function themeByTitle(title: string): Theme {
	return THEMES.find((t) => t.title === title) ?? THEMES[0];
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
	root.style.colorScheme = dark ? 'dark' : 'light';
	root.dataset.scheme = dark ? 'dark' : 'light';
}
