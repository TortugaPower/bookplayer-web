import { describe, expect, it } from 'vitest';
import { authorsOf, buildSearchString, parseResults } from './hardcover';

describe('buildSearchString', () => {
	it('drops numbering and appends the author, like Android', () => {
		// A number is only dropped before a dash, so a trailing track number stays.
		expect(buildSearchString('Jim Butcher - Ghost Story - 07', 'Jim Butcher')).toBe(
			'Jim Butcher - Ghost Story - 07, Jim Butcher'
		);
		expect(buildSearchString('07 - Ghost Story', '')).toBe('Ghost Story');
		expect(buildSearchString('01. Dune', '')).toBe('Dune');
		expect(buildSearchString('Mistborn Book 2', 'Brandon Sanderson')).toBe(
			'Mistborn, Brandon Sanderson'
		);
		expect(buildSearchString('The  Hobbit   Part 3', '')).toBe('The Hobbit');
	});
});

describe('parseResults', () => {
	const doc = {
		id: 42,
		title: 'Dune',
		image: { url: 'https://x/y.jpg' },
		contributions: [{ author: { name: 'Frank Herbert' } }]
	};

	it('reads Typesense hits', () => {
		const [b] = parseResults({ hits: [{ document: doc }] });
		expect(b.id).toBe('42');
		expect(authorsOf(b)).toBe('Frank Herbert');
	});

	it('reads an array or a JSON string', () => {
		expect(parseResults([doc])).toHaveLength(1);
		expect(parseResults(JSON.stringify({ hits: [{ document: doc }] }))).toHaveLength(1);
	});

	it('ignores junk', () => {
		expect(parseResults('not json')).toEqual([]);
		expect(parseResults({ hits: [{ document: { title: 'no id' } }] })).toEqual([]);
		expect(parseResults(null)).toEqual([]);
	});
});
