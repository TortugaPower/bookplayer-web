import { describe, expect, it } from 'vitest';
import { sanitize, volumeChildFileNames } from './media-names';

// The same names as the phone apps, or sync files one server book twice.
describe('media server file names', () => {
	it('replaces reserved characters like iOS and Android', () => {
		expect(sanitize('Dune: Part 1')).toBe('Dune_ Part 1');
		expect(sanitize('a//b??c')).toBe('a_b_c');
		expect(sanitize('..hidden_')).toBe('hidden');
		expect(sanitize('???')).toBe('untitled_file');
	});

	it('flattens a volume’s file paths and numbers clashes', () => {
		expect(
			volumeChildFileNames(['Disc 1/01.mp3', 'Disc 1\\02.mp3', '01.mp3', 'Disc 1 - 01.mp3', 'x'])
		).toEqual(['Disc 1 - 01.mp3', 'Disc 1 - 02.mp3', '01.mp3', 'Disc 1 - 01-2.mp3', 'x']);
		expect(volumeChildFileNames(['x', 'x'])).toEqual(['x', 'x-2']);
	});
});
