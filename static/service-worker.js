/*
 * Retires the service worker the old web app registered at this path.
 * Browsers that visited it re-check this file, install this version, which
 * clears the old caches, unregisters itself and reloads open tabs so they
 * load the new app from the network. The new app registers no service worker.
 */
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			const keys = await caches.keys();
			await Promise.all(keys.map((k) => caches.delete(k)));
			await self.registration.unregister();
			const tabs = await self.clients.matchAll({ type: 'window' });
			for (const tab of tabs) tab.navigate(tab.url);
		})()
	);
});
