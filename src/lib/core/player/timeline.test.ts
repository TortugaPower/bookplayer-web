import { describe, expect, it } from 'vitest';
import { ItemType, type Chapter, type LibraryItem } from '../types';
import {
	buildTimeline,
	chapterIndexAt,
	clampedSkipTarget,
	fileIndexAt,
	isFinishedAt,
	percentFor,
	smartRewindAmount
} from './timeline';

function book(uuid: string, duration: number): LibraryItem {
	return {
		uuid,
		title: uuid,
		author: null,
		duration,
		currentTime: 0,
		percentCompleted: 0,
		relativePath: `${uuid}.m4b`,
		remoteURL: null,
		artworkURL: null,
		originalFileName: null,
		orderRank: 0,
		isFinished: false,
		lastPlayDate: null,
		parentFolderUuid: null,
		type: ItemType.BOOK,
		synced: false,
		hasLocalFile: true
	};
}

function ch(bookUuid: string, start: number, duration: number, index: number): Chapter {
	return { id: `${bookUuid}-${index}`, bookUuid, title: `c${index}`, start, duration, index };
}

describe('buildTimeline', () => {
	it('flattens a bound book into whole-book chapters', () => {
		const t = buildTimeline(
			[book('a', 100), book('b', 50)],
			[[ch('a', 0, 60, 0), ch('a', 60, 40, 1)], []]
		);
		expect(t.duration).toBe(150);
		expect(t.chapters.map((c) => c.start)).toEqual([0, 60, 100]);
		expect(t.chapters[2].title).toBe('b');
		expect(t.chapters[2].fileIndex).toBe(1);
		expect(t.files[1].start).toBe(100);
	});
});

describe('lookups', () => {
	const t = buildTimeline(
		[book('a', 100), book('b', 50)],
		[[ch('a', 0, 60, 0), ch('a', 60, 40, 1)], []]
	);
	it('uses half-open ranges and clamps', () => {
		expect(chapterIndexAt(t, -5)).toBe(0);
		expect(chapterIndexAt(t, 59.99)).toBe(0);
		expect(chapterIndexAt(t, 60)).toBe(1);
		expect(chapterIndexAt(t, 999)).toBe(2);
		expect(fileIndexAt(t, 99.9)).toBe(0);
		expect(fileIndexAt(t, 100)).toBe(1);
	});
});

describe('clampedSkipTarget', () => {
	const t = buildTimeline([book('a', 100)], [[ch('a', 0, 60, 0), ch('a', 60, 40, 1)]]);
	it('rewind stays inside the chapter', () => {
		expect(clampedSkipTarget(t, 80, -10)).toBe(70);
	});
	it('rewind stops at the chapter start when it would cross', () => {
		expect(clampedSkipTarget(t, 70, -30)).toBe(60);
	});
	it('rewind within 3 s of the start crosses into the previous chapter', () => {
		expect(clampedSkipTarget(t, 62, -30)).toBe(32);
	});
	it('forward crossing the chapter end lands 10 ms after it', () => {
		expect(clampedSkipTarget(t, 50, 30)).toBeCloseTo(60.01, 5);
	});
	it('forward in the last chapter clamps to duration', () => {
		expect(clampedSkipTarget(t, 90, 30)).toBe(100);
	});
	it('rewind clamps to zero', () => {
		expect(clampedSkipTarget(t, 1, -30)).toBe(0);
	});
});

describe('rules', () => {
	it('smart rewind', () => {
		expect(smartRewindAmount(1, 30)).toBe(0);
		expect(smartRewindAmount(2, 30)).toBeCloseTo(2.2);
		expect(smartRewindAmount(100, 30)).toBe(12);
		expect(smartRewindAmount(10_000, 30)).toBe(30);
	});
	it('finished and percent', () => {
		expect(isFinishedAt(99, 100)).toBe(true);
		expect(isFinishedAt(98.9, 100)).toBe(false);
		expect(percentFor(50, 100, false)).toBe(0.5);
		expect(percentFor(50, 100, true)).toBe(1);
		expect(percentFor(500, 100, false)).toBe(1);
	});
});
