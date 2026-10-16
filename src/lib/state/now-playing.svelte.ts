/**
 * The now playing panel (the book page). Opened from the player it slides over
 * the current page without leaving it: the URL becomes the book's, so Back
 * closes it and a reload or shared link opens the book page directly.
 */
import { page } from '$app/state';
import { goto, pushState, replaceState } from '$app/navigation';
import { resolve } from '$app/paths';
import { parentPath } from '$lib/core/paths';
import type { LibraryItem } from '$lib/core/types';

export const nowPlaying = {
	/** The book the panel shows, or null when it is closed. */
	get uuid(): string | null {
		if (page.state.nowPlaying) return page.state.nowPlaying;
		return page.route.id === '/book/[uuid]' ? (page.params.uuid ?? null) : null;
	},
	get open(): boolean {
		return this.uuid !== null;
	}
};

export function openNowPlaying(uuid: string) {
	pushState(resolve('/book/[uuid]', { uuid }), { nowPlaying: uuid });
}

/** Show another book in the open panel (playback moved on), in place: Back still closes it. */
export function followNowPlaying(uuid: string) {
	const url = resolve('/book/[uuid]', { uuid });
	if (page.state.nowPlaying) replaceState(url, { nowPlaying: uuid });
	else void goto(url, { replaceState: true, noScroll: true, keepFocus: true });
}

/** Back to the page underneath, or to the book's folder when opened directly. */
export function closeNowPlaying(book: LibraryItem | null) {
	if (page.state.nowPlaying) {
		history.back();
		return;
	}
	const folder = book ? parentPath(book.relativePath) : '';
	void goto(folder ? resolve('/library/[...path]', { path: folder }) : resolve('/library'));
}

/** Link handler: a plain click opens the panel; modified clicks keep the link's default. */
export function nowPlayingClick(e: MouseEvent, uuid: string) {
	if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
	e.preventDefault();
	openNowPlaying(uuid);
}
