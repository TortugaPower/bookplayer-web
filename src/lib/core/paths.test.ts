import { describe, expect, it } from 'vitest';
import {
	ancestors,
	mediaType,
	withMediaType,
	isDirectChild,
	isDescendant,
	joinPath,
	naturalCompare,
	parentPath,
	stripExtension
} from './paths';

describe('paths', () => {
	it('parent and children', () => {
		expect(parentPath('A/b.mp3')).toBe('A');
		expect(parentPath('b.mp3')).toBe('');
		expect(isDirectChild('', 'b.mp3')).toBe(true);
		expect(isDirectChild('', 'A/b.mp3')).toBe(false);
		expect(isDirectChild('A', 'A/b.mp3')).toBe(true);
		expect(isDirectChild('A', 'A/x/b.mp3')).toBe(false);
		expect(isDescendant('A', 'A/x/b.mp3')).toBe(true);
		expect(isDescendant('AB', 'A/x')).toBe(false);
		expect(ancestors('A/B/c.mp3')).toEqual(['A/B', 'A']);
		expect(joinPath('', 'x')).toBe('x');
		expect(stripExtension('book.m4b')).toBe('book');
		expect(stripExtension('.hidden')).toBe('.hidden');
	});
	it('natural order', () => {
		expect(['Chapter 10', 'Chapter 2'].sort(naturalCompare)).toEqual(['Chapter 2', 'Chapter 10']);
	});
	it('types a stored copy from its name, as Safari needs to play an M4B', () => {
		expect(mediaType('Book.M4B')).toBe('audio/mp4');
		expect(mediaType('Show.mp4')).toBe('video/mp4');
		expect(mediaType('clip.3gp')).toBe('video/3gpp');
		expect(mediaType('song.mid')).toBeNull();
		const untyped = new Blob([new Uint8Array(4)]);
		const typed = withMediaType(untyped, 'Book.m4b');
		expect(typed.type).toBe('audio/mp4');
		expect(typed.size).toBe(4);
		// A type of its own is kept, and an unknown name leaves the blob as it is.
		const own = new Blob([], { type: 'audio/x-m4b' });
		expect(withMediaType(own, 'Book.m4b')).toBe(own);
		expect(withMediaType(untyped, 'song.mid')).toBe(untyped);
	});
});
