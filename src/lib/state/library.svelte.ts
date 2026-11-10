import * as repo from '$lib/core/library/repository';
import { onLibraryChange } from '$lib/core/library/repository';
import { requestFetch } from '$lib/core/sync/engine';
import { onOutboxChange } from '$lib/core/sync/outbox';
import { getSort, setSort } from '$lib/core/settings';
import type { LibraryItem, SortPreference } from '$lib/core/types';
import { queueSortPreference } from '$lib/core/sync/engine';

class LibraryState {
	folder = $state<LibraryItem | null>(null);
	items = $state<LibraryItem[]>([]);
	loading = $state(true);
	pendingTasks = $state(0);
	sort = $state<SortPreference>({ sort: 'custom', reversed: false });
	private version = 0;

	constructor() {
		onLibraryChange(() => void this.reload());
		onOutboxChange((n) => (this.pendingTasks = n));
		// Back in the tab: the folder on screen catches up too, as iOS syncs the
		// list on screen on returning to the foreground (the root is fetched by
		// the layout). The fetch keeps its throttle and busy-queue skip.
		if (typeof document !== 'undefined')
			document.addEventListener('visibilitychange', () => {
				if (document.visibilityState === 'visible' && this.folder)
					void requestFetch(this.folder.relativePath);
			});
	}

	async open(path: string) {
		this.loading = true;
		this.folder = path ? ((await repo.getItemByPath(path)) ?? null) : null;
		this.sort = getSort(this.folder?.uuid ?? null);
		await this.reload();
		this.loading = false;
		void requestFetch(this.folder?.relativePath ?? '');
	}

	async reload() {
		const v = ++this.version;
		const items = await repo.sortedChildren(this.folder);
		if (v === this.version) this.items = items;
	}

	async refresh() {
		await requestFetch(this.folder?.relativePath ?? '', { force: true });
	}

	async setSort(pref: SortPreference) {
		setSort(this.folder?.uuid ?? null, pref);
		this.sort = pref;
		await this.reload();
		void queueSortPreference(this.folder?.uuid ?? null);
	}
}

export const library = new LibraryState();
