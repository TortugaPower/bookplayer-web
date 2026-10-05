/**
 * Persisted preferences. Keys and defaults match the Android app so a user
 * moving between platforms gets the same behavior.
 */
import type { SortPreference } from './types';

export interface Settings {
	playback_speed: number;
	playback_volume: number;
	volume_boost: boolean;
	rewind_interval: number;
	forward_interval: number;
	smart_rewind: boolean;
	smart_rewind_limit: number;
	auto_sleep_timer: boolean;
	quick_action_1: number;
	quick_action_2: number;
	quick_action_3: number;
	global_speed_control: boolean;
	progress_bar_seeking: boolean;
	list_button_opens: 'Chapters' | 'Bookmarks';
	use_remaining_time: boolean;
	use_chapter_context: boolean;
	autoplay_library: boolean;
	autoplay_restart_finished: boolean;
	prevent_autolock: boolean;
	show_progress_percentage: boolean;
	show_original_file_name: boolean;
	app_theme: string;
	theme_use_system_mode: boolean;
	theme_use_dark_variant: boolean;
	last_item_uuid: string | null;
	ask_review: boolean;
	disable_crash_reports: boolean;
	video_show_on_start: boolean;
	video_panel_corner: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
	video_pip_on_hide: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
	playback_speed: 1.0,
	playback_volume: 1.0,
	volume_boost: false,
	rewind_interval: 30,
	forward_interval: 30,
	smart_rewind: true,
	smart_rewind_limit: 30,
	auto_sleep_timer: false,
	quick_action_1: 1.0,
	quick_action_2: 2.0,
	quick_action_3: 3.0,
	global_speed_control: false,
	progress_bar_seeking: true,
	list_button_opens: 'Chapters',
	use_remaining_time: true,
	use_chapter_context: true,
	autoplay_library: true,
	autoplay_restart_finished: true,
	prevent_autolock: false,
	show_progress_percentage: false,
	show_original_file_name: false,
	app_theme: 'Default / Dark',
	theme_use_system_mode: true,
	theme_use_dark_variant: true,
	last_item_uuid: null,
	ask_review: false,
	disable_crash_reports: false,
	video_show_on_start: true,
	video_panel_corner: 'bottom-right',
	video_pip_on_hide: false
};

/** The twelve skip interval choices, in seconds. */
export const SKIP_INTERVALS = [2, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240];

/** Sleep timer presets in minutes. */
export const SLEEP_PRESETS = [5, 10, 15, 30, 45, 60];

export const SPEED_MIN = 0.5;
export const SPEED_MAX = 4.0;
export const SPEED_STEP = 0.1;
export const SPEED_PICKER_STEP = 0.05;
/** Speed cycle used by Auto, Wear and the notification. */
export const SPEED_CYCLE = [0.8, 1.0, 1.2, 1.5, 1.8, 2.0];

const STORAGE_KEY = 'bookplayer.settings.v1';
const SORT_KEY = 'bookplayer.sort.v1';

type Listener = (settings: Settings) => void;
const listeners = new Set<Listener>();

let current: Settings = load();

function load(): Settings {
	if (typeof localStorage === 'undefined') return { ...DEFAULT_SETTINGS };
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return { ...DEFAULT_SETTINGS };
		const parsed = JSON.parse(raw) as Partial<Settings>;
		return { ...DEFAULT_SETTINGS, ...parsed };
	} catch {
		return { ...DEFAULT_SETTINGS };
	}
}

export function getSettings(): Settings {
	return current;
}

export function updateSettings(patch: Partial<Settings>): Settings {
	current = { ...current, ...patch };
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
	} catch {
		/* private mode or quota: keep the in-memory value */
	}
	for (const l of listeners) l(current);
	return current;
}

export function subscribeSettings(listener: Listener): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Sort preferences per level: `library_sort:default` or `library_sort:<folderUuid>`. */
export function sortKeyFor(folderUuid: string | null): string {
	return `library_sort:${folderUuid ?? 'default'}`;
}

function loadSorts(): Record<string, SortPreference> {
	if (typeof localStorage === 'undefined') return {};
	try {
		return JSON.parse(localStorage.getItem(SORT_KEY) ?? '{}');
	} catch {
		return {};
	}
}

let sorts = loadSorts();

export function getSort(folderUuid: string | null): SortPreference {
	return sorts[sortKeyFor(folderUuid)] ?? { sort: 'custom', reversed: false };
}

export function setSort(folderUuid: string | null, pref: SortPreference): void {
	sorts = { ...sorts, [sortKeyFor(folderUuid)]: pref };
	try {
		localStorage.setItem(SORT_KEY, JSON.stringify(sorts));
	} catch {
		/* ignore */
	}
}

/** Raw wire form: `metadataTitle`, `fileName`, `mostRecent`, `custom`, with `_reversed` suffix. */
export function encodeSort(pref: SortPreference): string {
	return pref.reversed ? `${pref.sort}_reversed` : pref.sort;
}

export function decodeSort(raw: string): SortPreference {
	const reversed = raw.endsWith('_reversed');
	const sort = (reversed ? raw.slice(0, -'_reversed'.length) : raw) as SortPreference['sort'];
	const valid: SortPreference['sort'][] = ['metadataTitle', 'fileName', 'mostRecent', 'custom'];
	return { sort: valid.includes(sort) ? sort : 'custom', reversed };
}
