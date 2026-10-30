/**
 * The Tip Jar's popup. Tips are picked on the /tips page; this only says
 * thanks once RevenueCat's checkout went through.
 */
class TipJarState {
	open = $state(false);
}

export const tipJar = new TipJarState();

export function thankForTip() {
	tipJar.open = true;
}
