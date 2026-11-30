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

/**
 * The name a new passkey gets, such as "Chrome on Mac". A page can't read the
 * computer's own name (iOS sends "Pedro's iPhone", Android the model), so the
 * browser tells two passkeys made on one machine apart.
 */
export function deviceName(ua: string = navigator.userAgent): string {
	return `${browserName(ua)} on ${osName(ua)}`;
}

function browserName(ua: string): string {
	// Order matters: Edge and Opera also say "Chrome", and Chrome also says "Safari".
	if (/Edg(e|A|iOS)?\//.test(ua)) return 'Edge';
	if (/OPR\/|Opera/.test(ua)) return 'Opera';
	if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
	if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet';
	if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
	if (/Safari\//.test(ua)) return 'Safari';
	return 'Browser';
}

function osName(ua: string): string {
	if (/iPhone/.test(ua)) return 'iPhone';
	if (/iPad/.test(ua)) return 'iPad';
	if (/Android/.test(ua)) return 'Android';
	if (/CrOS/.test(ua)) return 'ChromeOS';
	if (/Macintosh/.test(ua)) return 'Mac';
	if (/Windows/.test(ua)) return 'Windows';
	if (/Linux/.test(ua)) return 'Linux';
	return 'the web';
}
