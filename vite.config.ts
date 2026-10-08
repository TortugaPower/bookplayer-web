import { paraglideVitePlugin } from '@inlang/paraglide-js';
import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';

export default defineConfig(({ mode }) => {
	// API_PROXY_TARGET (dev only): forward /api/* to a backend, so the browser
	// never makes a cross-origin request. Pair it with PUBLIC_API_BASE_URL=/api/v1.
	const env = loadEnv(mode, process.cwd(), '');
	const proxyTarget = env.API_PROXY_TARGET;
	return {
		plugins: [
			sveltekit({
				compilerOptions: {
					// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
					runes: ({ filename }) =>
						filename.split(/[/\\]/).includes('node_modules') ? undefined : true
				},
				// Single-page app: every route falls back to index.html so the same build
				// serves S3 and the Tauri shell.
				adapter: adapter({ fallback: 'index.html', strict: false })
			}),

			paraglideVitePlugin({
				project: './project.inlang',
				outdir: './src/lib/paraglide',
				emitTsDeclarations: true,
				strategy: ['localStorage', 'preferredLanguage', 'baseLocale'],
				// One layout for dev and builds (the plugin's default differs between
				// them), so a build never rewrites the files a running dev server
				// uses. `npm run i18n` compiles with these same settings.
				outputStructure: 'locale-modules'
			})
		],
		// Tauri expects a fixed port and no HMR overlay stealing focus.
		server: {
			// IPv4 loopback: `localhost` resolves to ::1 on macOS, but Tailscale
			// serve and Tauri forward to 127.0.0.1.
			host: '127.0.0.1',
			port: 6767,
			strictPort: true,
			// Allow the dev server to be reached through a Tailscale HTTPS name.
			allowedHosts: ['.ts.net'],
			proxy: proxyTarget
				? {
						'/api': {
							target: proxyTarget,
							changeOrigin: true,
							rewrite: (path) => path.replace(/^\/api/, '')
						}
					}
				: undefined
		},
		test: {
			expect: { requireAssertions: true },
			projects: [
				{
					extends: './vite.config.ts',
					test: {
						name: 'unit',
						environment: 'node',
						include: ['src/**/*.{test,spec}.{js,ts}'],
						exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
					}
				}
			]
		}
	};
});
