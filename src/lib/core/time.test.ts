import { describe, expect, it } from 'vitest';
import { formatDuration } from './time';

describe('formatDuration', () => {
	it('pads minutes and shows hours only when present', () => {
		expect(formatDuration(0)).toBe('00:00');
		expect(formatDuration(507)).toBe('08:27');
		expect(formatDuration(3830)).toBe('01:03:50');
		expect(formatDuration(-5)).toBe('00:00');
		expect(formatDuration(59.9)).toBe('00:59');
	});
});
