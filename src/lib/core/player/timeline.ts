/**
 * Pure playback math: bound-book flattening, chapter lookup, skip clamping and
 * smart rewind. No DOM, fully unit-testable.
 */
import type { Chapter, LibraryItem } from '../types';
import { clamp } from '../time';

/** One entry of the flattened whole-book chapter list. */
export interface TimelineChapter {
	title: string;
	/** Whole-book start, seconds. */
	start: number;
	duration: number;
	/** Start within its own file. */
	chapterOffset: number;
	/** Index of the file in `files`. */
	fileIndex: number;
	index: number;
}

export interface TimelineFile {
	item: LibraryItem;
	/** Whole-book offset of the file start. */
	start: number;
	duration: number;
}

export interface Timeline {
	files: TimelineFile[];
	chapters: TimelineChapter[];
	duration: number;
}

/**
 * Build the whole-book timeline. `chaptersByFile[i]` are the file-local
 * chapters of `files[i]`; a file with none becomes one chapter.
 */
export function buildTimeline(files: LibraryItem[], chaptersByFile: Chapter[][]): Timeline {
	const outFiles: TimelineFile[] = [];
	const outChapters: TimelineChapter[] = [];
	let cursor = 0;
	files.forEach((item, fileIndex) => {
		const fileDuration = item.duration || 0;
		outFiles.push({ item, start: cursor, duration: fileDuration });
		const local = [...(chaptersByFile[fileIndex] ?? [])].sort((a, b) => a.start - b.start);
		if (local.length === 0) {
			outChapters.push({
				title: item.title,
				start: cursor,
				duration: fileDuration,
				chapterOffset: 0,
				fileIndex,
				index: outChapters.length
			});
		} else {
			for (const c of local) {
				outChapters.push({
					title: c.title,
					start: cursor + c.start,
					duration: c.duration,
					chapterOffset: c.start,
					fileIndex,
					index: outChapters.length
				});
			}
		}
		cursor += fileDuration;
	});
	const last = outChapters[outChapters.length - 1];
	const duration = last ? Math.max(cursor, last.start + last.duration) : cursor;
	return { files: outFiles, chapters: outChapters, duration };
}

/** Half-open range lookup, clamped to the first or last chapter. */
export function chapterIndexAt(timeline: Timeline, time: number): number {
	const { chapters } = timeline;
	if (chapters.length === 0) return -1;
	if (time < chapters[0].start) return 0;
	for (let i = chapters.length - 1; i >= 0; i--) {
		if (time >= chapters[i].start) return i;
	}
	return chapters.length - 1;
}

export function fileIndexAt(timeline: Timeline, time: number): number {
	const { files } = timeline;
	if (files.length === 0) return -1;
	for (let i = files.length - 1; i >= 0; i--) {
		if (time >= files[i].start) return i;
	}
	return 0;
}

/**
 * Skip clamping. Rewind stops at the chapter start unless the target stays
 * inside the chapter or the position is within 3 s of the chapter start, in
 * which case it crosses into the previous chapter. Forward that would cross the
 * chapter end lands 10 ms after it. Everything clamps to 0..duration.
 */
export function clampedSkipTarget(timeline: Timeline, position: number, delta: number): number {
	const idx = chapterIndexAt(timeline, position);
	if (idx === -1) return clamp(position + delta, 0, timeline.duration);
	const ch = timeline.chapters[idx];
	const target = position + delta;
	if (delta < 0) {
		const withinChapter = target >= ch.start;
		const nearStart = position - ch.start < 3;
		if (withinChapter || nearStart) return clamp(target, 0, timeline.duration);
		return ch.start;
	}
	const end = ch.start + ch.duration;
	if (target >= end && idx < timeline.chapters.length - 1)
		return clamp(end + 0.01, 0, timeline.duration);
	return clamp(target, 0, timeline.duration);
}

/** `min(pauseSeconds / 10 + 2, limit)`, only after a pause of at least 2 s. */
export function smartRewindAmount(pauseSeconds: number, limit: number): number {
	if (pauseSeconds < 2) return 0;
	return Math.min(pauseSeconds / 10 + 2, limit);
}

/** Finished when position >= duration - 1 s. */
export function isFinishedAt(position: number, duration: number): boolean {
	return duration > 0 && position >= duration - 1;
}

export function percentFor(currentTime: number, duration: number, finished: boolean): number {
	if (finished) return 1;
	if (duration <= 0) return 0;
	return clamp(currentTime / duration, 0, 1);
}
