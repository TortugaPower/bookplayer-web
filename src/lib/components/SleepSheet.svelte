<script lang="ts">
	import { player, playerView } from '$lib/state/player.svelte';
	import { SLEEP_PRESETS } from '$lib/core/settings';
	import { m } from '$lib/paraglide/messages';

	let { ondone }: { ondone: () => void } = $props();
	let hours = $state(0);
	let minutes = $state(30);
	const s = $derived(playerView.s);

	function pick(mode: 'off' | 'chapter' | number) {
		player.setSleep(mode);
		ondone();
	}
</script>

<div class="grid" role="group" aria-label={m.player_sleep()}>
	<button
		type="button"
		class="btn"
		class:primary={s.sleep.kind === 'off'}
		onclick={() => pick('off')}>{m.sleep_off()}</button
	>
	{#each SLEEP_PRESETS as min (min)}
		<button type="button" class="btn" onclick={() => pick(min * 60)}
			>{m.sleep_minutes({ minutes: min })}</button
		>
	{/each}
	<button
		type="button"
		class="btn"
		class:primary={s.sleep.kind === 'chapter'}
		onclick={() => pick('chapter')}>{m.sleep_end_of_chapter()}</button
	>
</div>
<form
	class="custom"
	onsubmit={(e) => {
		e.preventDefault();
		const total = hours * 3600 + minutes * 60;
		if (total > 0) pick(total);
	}}
>
	<span class="muted">{m.sleep_custom()}</span>
	<div class="field">
		<label for="sleep-h">{m.sleep_hours()}</label>
		<input id="sleep-h" type="number" min="0" max="23" bind:value={hours} />
	</div>
	<div class="field">
		<label for="sleep-m">{m.sleep_minutes_label()}</label>
		<input id="sleep-m" type="number" min="0" max="59" bind:value={minutes} />
	</div>
	<button type="submit" class="btn primary">{m.sleep_start()}</button>
</form>

<style>
	.grid {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 8px;
		margin-bottom: 16px;
	}
	.custom {
		display: grid;
		grid-template-columns: auto 1fr 1fr auto;
		gap: 8px;
		align-items: end;
	}
</style>
