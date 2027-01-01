// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	/** package.json's version, filled in by vite.config.ts. */
	const __APP_VERSION__: string;
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		interface PageState {
			/** The book the now playing panel shows, opened over the current page. */
			nowPlaying?: string;
		}
		// interface Platform {}
	}
}

export {};
