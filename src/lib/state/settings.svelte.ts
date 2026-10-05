import { getSettings, subscribeSettings, updateSettings, type Settings } from '$lib/core/settings';

class SettingsState {
	value = $state<Settings>(getSettings());

	constructor() {
		subscribeSettings((s) => (this.value = s));
	}

	set<K extends keyof Settings>(key: K, v: Settings[K]) {
		updateSettings({ [key]: v } as Partial<Settings>);
	}
}

export const settings = new SettingsState();
