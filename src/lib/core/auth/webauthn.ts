/** base64url helpers for WebAuthn payloads. */
export function b64urlToBytes(s: string): Uint8Array {
	const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
	const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + pad;
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

export function bytesToB64url(buf: ArrayBuffer | Uint8Array): string {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function passkeysSupported(): boolean {
	return typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials;
}

export function deviceName(): string {
	const ua = navigator.userAgent;
	if (/Macintosh/.test(ua)) return 'Mac browser';
	if (/Windows/.test(ua)) return 'Windows browser';
	if (/Linux/.test(ua)) return 'Linux browser';
	if (/iPhone|iPad/.test(ua)) return 'iOS browser';
	if (/Android/.test(ua)) return 'Android browser';
	return 'Web browser';
}
