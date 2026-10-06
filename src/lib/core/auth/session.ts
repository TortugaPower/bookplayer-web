/**
 * Token and account storage. In the browser the API token is encrypted with
 * AES-GCM under a non-extractable key kept in IndexedDB, the most protected
 * storage a browser offers; a token that fails to decrypt is treated as
 * signed out. The desktop app's SQLite store cannot hold a CryptoKey and lives
 * in the user's private app-data directory, so the token is kept there as is.
 */
import { getStore, kvDelete, kvGet, kvSet } from '../db';
import type { Account } from '../types';

const KEY_ID = 'session-key';
const TOKEN_KEY = 'bookplayer.session.v1';

interface StoredToken {
	iv: string;
	data: string;
}

let cachedToken: string | null | undefined;
let cachedAccount: Account | null | undefined;

async function platformSecureKv(): Promise<boolean> {
	return (await getStore()).secureKv;
}

async function getKey(): Promise<CryptoKey> {
	const existing = await kvGet<CryptoKey>(KEY_ID);
	if (existing instanceof CryptoKey) return existing;
	const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
		'encrypt',
		'decrypt'
	]);
	await kvSet(KEY_ID, key);
	return key;
}

function toBase64(bytes: Uint8Array): string {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}

function fromBase64(s: string): Uint8Array {
	const bin = atob(s);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

/**
 * Protect a secret kept in a row, such as a connection token: encrypted with
 * the session key in the browser, as is on desktop.
 */
export async function sealSecret(plain: string): Promise<string> {
	if (await platformSecureKv()) return plain;
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const data = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv },
		await getKey(),
		new TextEncoder().encode(plain) as BufferSource
	);
	return JSON.stringify({ iv: toBase64(iv), data: toBase64(new Uint8Array(data)) });
}

/** Reverse of `sealSecret`. Null when the secret cannot be read back. */
export async function openSecret(sealed: string): Promise<string | null> {
	if (await platformSecureKv()) return sealed;
	try {
		const stored = JSON.parse(sealed) as StoredToken;
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: fromBase64(stored.iv) as BufferSource },
			await getKey(),
			fromBase64(stored.data) as BufferSource
		);
		return new TextDecoder().decode(plain);
	} catch {
		return null;
	}
}

export async function storeToken(token: string): Promise<void> {
	if (await platformSecureKv()) {
		await kvSet(TOKEN_KEY, token);
		cachedToken = token;
		return;
	}
	const key = await getKey();
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const data = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv },
		key,
		new TextEncoder().encode(token) as BufferSource
	);
	const stored: StoredToken = { iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
	localStorage.setItem(TOKEN_KEY, JSON.stringify(stored));
	cachedToken = token;
}

export async function loadToken(): Promise<string | null> {
	if (cachedToken !== undefined) return cachedToken;
	if (await platformSecureKv()) return (cachedToken = (await kvGet<string>(TOKEN_KEY)) ?? null);
	try {
		const raw = localStorage.getItem(TOKEN_KEY);
		if (!raw) return (cachedToken = null);
		const stored = JSON.parse(raw) as StoredToken;
		const key = await getKey();
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: fromBase64(stored.iv) as BufferSource },
			key,
			fromBase64(stored.data) as BufferSource
		);
		return (cachedToken = new TextDecoder().decode(plain));
	} catch {
		// Corrupt or undecryptable: signed out.
		localStorage.removeItem(TOKEN_KEY);
		return (cachedToken = null);
	}
}

export function clearToken(): void {
	localStorage.removeItem(TOKEN_KEY);
	void kvDelete(TOKEN_KEY);
	cachedToken = null;
}

export async function saveAccount(account: Account): Promise<void> {
	const store = await getStore();
	await store.clear('accounts');
	await store.put('accounts', account);
	cachedAccount = account;
}

export async function loadAccount(): Promise<Account | null> {
	if (cachedAccount !== undefined) return cachedAccount;
	const rows = await (await getStore()).getAll<Account>('accounts');
	return (cachedAccount = rows[0] ?? null);
}

export async function clearAccount(): Promise<void> {
	await (await getStore()).clear('accounts');
	cachedAccount = null;
}
