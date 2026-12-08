/**
 * Whether the floating video panel shows, as the player changes. A video book
 * starting shows it when the setting says so; anything else hides it.
 *
 * Pressing another book hides it at once (the player switches on the press). If
 * that book can't start, the player puts the video back: the panel then comes
 * back as it was, shown or hidden, instead of counting as a new start.
 */
export interface PanelMemory {
	/** The video book the panel last showed for, or null after another book loaded. */
	lastUuid: string | null;
	/** How the panel was when a switch away from that video began; null otherwise. */
	parked: boolean | null;
}

export const freshPanel = (): PanelMemory => ({ lastUuid: null, parked: null });

export function nextPanel(
	s: {
		isVideo: boolean;
		item: { uuid: string } | null;
		loading: boolean;
		/** Set once a book has loaded; null during a switch and after one that failed. */
		timeline: unknown;
	},
	visible: boolean,
	memory: PanelMemory,
	showOnStart: boolean
): { visible: boolean; memory: PanelMemory } {
	// `isVideo` is known only once the file's source is set, after the item.
	if (s.isVideo && s.item) {
		const uuid = s.item.uuid;
		if (uuid !== memory.lastUuid) visible = showOnStart ? true : visible;
		// The same video back after a switch that failed: as it was.
		else if (memory.parked !== null) visible = memory.parked;
		return { visible, memory: { lastUuid: uuid, parked: null } };
	}
	// Another book really loaded (it has a timeline), or nothing is loaded: a video
	// after this is a new start.
	if (!s.loading && (s.item === null || s.timeline !== null))
		return { visible: false, memory: freshPanel() };
	// Mid-switch, or a switch that failed and is about to put this video back (a
	// missing file reports its problem first): keep how the panel was.
	const parked = memory.parked ?? (memory.lastUuid ? visible : null);
	return { visible: false, memory: { lastUuid: memory.lastUuid, parked } };
}
