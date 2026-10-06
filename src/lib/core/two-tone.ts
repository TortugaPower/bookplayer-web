/**
 * The second tone of each theme, web only for now (the phone apps' Themes.json
 * has one accent). Themes are two-tone by default:
 *
 * - `accent` is what you tap: buttons, links, switches, selection.
 * - `accent2` is what's playing: the play button, progress, the current chapter.
 *
 * A theme listed with `null` stays one-tone (its second tone is its accent).
 * Every value reads at 3:1 or better on its own page background.
 */
export const SECOND_TONES: Record<string, { light: string; dark: string } | null> = {
	'Default / Dark': { light: '#D4552A', dark: '#FF8A5C' },
	'Default / Pure Black': null,
	'Blue Marine': { light: '#A8690F', dark: '#E8C07D' },
	'Rose Blush': { light: '#7036D8', dark: '#B48CFF' },
	Ayu: { light: '#1F7FC4', dark: '#73D0FF' },
	Vintage: { light: '#B0573A', dark: '#DE9068' },
	Sepia: { light: '#3F7564', dark: '#8DB8A6' },
	Sky: { light: '#C94A33', dark: '#F08A74' },
	'Duotone Heat': { light: '#C8501A', dark: '#FF8A4C' },
	Forest: { light: '#A6620F', dark: '#E3A64B' },
	Barbershop: { light: '#2D5BD3', dark: '#8FB0FF' }
};
