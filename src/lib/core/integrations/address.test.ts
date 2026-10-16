import { describe, expect, it } from 'vitest';
import { buildServerUrl, canonicalServerKey, fieldsFromUrl, splitPasted } from './address';

describe('buildServerUrl', () => {
	it('builds from fields, with or without a port and path', () => {
		expect(buildServerUrl({ scheme: 'https', host: 'media.example.com', port: '' })).toBe(
			'https://media.example.com/'
		);
		expect(buildServerUrl({ scheme: 'http', host: '192.168.1.20', port: '8096' })).toBe(
			'http://192.168.1.20:8096/'
		);
		expect(buildServerUrl({ scheme: 'https', host: 'example.com/jellyfin/', port: '' })).toBe(
			'https://example.com/jellyfin/'
		);
	});

	it('splits a pasted URL', () => {
		expect(
			splitPasted({ scheme: 'https', host: 'http://abs.lan:13378/audiobookshelf/', port: '' })
		).toEqual({ scheme: 'http', host: 'abs.lan/audiobookshelf', port: '13378' });
	});

	it('rejects bad input', () => {
		expect(buildServerUrl({ scheme: 'https', host: '', port: '' })).toBeNull();
		expect(buildServerUrl({ scheme: 'https', host: 'a b', port: '' })).toBeNull();
		expect(buildServerUrl({ scheme: 'https', host: 'user@host', port: '' })).toBeNull();
		expect(buildServerUrl({ scheme: 'https', host: 'host', port: '70000' })).toBeNull();
	});

	it('round-trips through fieldsFromUrl', () => {
		const url = 'http://abs.lan:13378/sub/';
		expect(buildServerUrl(fieldsFromUrl(url))).toBe(url);
	});
});

describe('canonicalServerKey', () => {
	it('matches Android', () => {
		expect(canonicalServerKey('HTTPS://Media.Example.com:443/')).toBe('https://media.example.com');
		expect(canonicalServerKey('http://host:80/jf/')).toBe('http://host/jf');
		expect(canonicalServerKey('http://host:8096')).toBe('http://host:8096');
	});
});
