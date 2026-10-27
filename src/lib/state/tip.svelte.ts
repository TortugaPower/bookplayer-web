/**
 * The Tip Jar's popup. Tips are picked on the /tips page; this only shows
 * what follows checkout: "finish in your browser" on desktop, then thanks.
 */
class TipJarState {
	open = $state(false);
	step = $state<'browser' | 'thanks'>('thanks');
}

export const tipJar = new TipJarState();

/** Desktop app: checkout opened in the browser. */
export function awaitTipInBrowser() {
	tipJar.step = 'browser';
	tipJar.open = true;
}

/** Back from Stripe Checkout, paid. */
export function thankForTip() {
	tipJar.step = 'thanks';
	tipJar.open = true;
}

/** `?tip=success` is Stripe Checkout sending the tipper back. */
export const TIP_PARAM = 'tip';
