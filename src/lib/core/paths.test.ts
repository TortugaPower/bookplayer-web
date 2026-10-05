import { describe, expect, it } from 'vitest';
import {
	ancestors,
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
});
