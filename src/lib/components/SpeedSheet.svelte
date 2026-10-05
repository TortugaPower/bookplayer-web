<script lang="ts">
	import { player, playerView } from '$lib/state/player.svelte';
	import { settings } from '$lib/state/settings.svelte';
	import { SPEED_MAX, SPEED_MIN, SPEED_PICKER_STEP, SPEED_STEP } from '$lib/core/settings';
	import { m } from '$lib/paraglide/messages';

	const s = $derived(playerView.s);
	const quick = $derived([
		settings.value.quick_action_1,
		settings.value.quick_action_2,
		settings.value.quick_action_3
	]);
	const fmt = (n: number) => (Math.round(n * 100) % 10 === 0 ? n.toFixed(1) : n.toFixed(2));
</script>

<div class="row">
	<button
		type="button"
		class="btn"
		onclick={() => player.setSpeed(s.speed - SPEED_STEP)}
		aria-label="-{SPEED_STEP}">−</button
	>
	<output class="value" aria-live="polite">{fmt(s.speed)}x</output>
	<button
		type="button"
		class="btn"
		onclick={() => player.setSpeed(s.speed + SPEED_STEP)}
		aria-label="+{SPEED_STEP}">+</button
	>
</div>
<input
	type="range"
	min={SPEED_MIN}
	max={SPEED_MAX}
	step={SPEED_PICKER_STEP}
	value={s.speed}
	oninput={(e) => player.setSpeed((e.target as HTMLInputElement).valueAsNumber)}
	aria-label={m.player_speed()}
/>
<div class="quick">
	{#each quick as q, i (i)}
		<button
			type="button"
			class="btn"
			class:primary={Math.abs(q - s.speed) < 0.001}
			onclick={() => player.setSpeed(q)}>{fmt(q)}x</button
		>
	{/each}
</div>

<style>
	.row {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 16px;
		margin-bottom: 12px;
	}
	.value {
		font-size: 28px;
		font-weight: 600;
		min-width: 90px;
		text-align: center;
		font-variant-numeric: tabular-nums;
	}
	input[type='range'] {
		width: 100%;
		accent-color: var(--accent);
		margin-bottom: 16px;
	}
	.quick {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 8px;
	}
</style>
