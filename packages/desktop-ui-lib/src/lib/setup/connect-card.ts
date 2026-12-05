/**
 * The optional "Connect to Ever Platform" card of the setup wizard, as plain functions.
 *
 * It is offered once, in the last step, to the person who installs a server of their own (Gauzy Server,
 * Gauzy API Server, or Gauzy Desktop with its integrated server): what connecting brings, "Connect after
 * setup" and "Not now". It never holds the wizard: every field and button of the step works with the
 * card on screen, and either answer only removes it. The wizard asks for no licence key and no connect
 * code.
 *
 * The wizard is core code: it names no address and opens nothing. Connecting starts in the app itself,
 * under Integrations > Ever Platform, where the Ever Platform module is (`tools/egress-audit` holds
 * every file outside the modules to naming no Ever host).
 *
 * It is not offered where the app connects to a server somebody else runs (the Timer and Agent apps, a
 * custom server, Ever's live server): the people who see it are the ones who run the installation.
 */

/** Where this app remembers that the wizard's card was answered (once, whatever the answer). */
export const SETUP_CONNECT_CARD_STORAGE_KEY = 'ever-connect.setup-card';

/**
 * Where the app's own first-run card (the Ever Platform module's, on the page that follows setup) keeps
 * its answer. "Not now" in the wizard is written there too, so the question is not asked again a minute
 * later; "Connect after setup" is not, because that card is where connecting starts.
 */
export const APP_CONNECT_CARD_STORAGE_KEY = 'ever-connect.connect-card';

/** What connecting brings, in the order the card lists it (translation keys). */
export const SETUP_CONNECT_BENEFITS: ReadonlyArray<string> = Object.freeze([
	'TIMER_TRACKER.SETUP.CONNECT_CARD.BENEFIT_ORGANIZATIONS',
	'TIMER_TRACKER.SETUP.CONNECT_CARD.BENEFIT_PROFILE',
	'TIMER_TRACKER.SETUP.CONNECT_CARD.BENEFIT_CREDITS',
	'TIMER_TRACKER.SETUP.CONNECT_CARD.BENEFIT_EVER_ID',
	'TIMER_TRACKER.SETUP.CONNECT_CARD.BENEFIT_LICENCES'
]);

/** `connect`: "Connect after setup" (the wizard itself connects nothing). */
export type SetupConnectChoice = 'connect' | 'not_now';

/** The part of `Storage` the card uses (`localStorage`, or a stand-in). */
export interface SetupKeyValueStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

/** This app's `localStorage`, or `null` where there is none: the card then remembers nothing and still works. */
export function setupStorage(): SetupKeyValueStore | null {
	try {
		return typeof window === 'undefined' ? null : (window.localStorage ?? null);
	} catch {
		return null;
	}
}

/** Whether the card was answered in this app already. */
export function setupConnectCardAnswered(storage: SetupKeyValueStore | null | undefined): boolean {
	try {
		return !!storage?.getItem(SETUP_CONNECT_CARD_STORAGE_KEY);
	} catch {
		return false;
	}
}

/** Remembers the answer, so the card is not shown again. Storage that refuses is ignored. */
export function answerSetupConnectCard(
	storage: SetupKeyValueStore | null | undefined,
	choice: SetupConnectChoice,
	now: number
): void {
	try {
		const answer = JSON.stringify({ choice, at: now });
		storage?.setItem(SETUP_CONNECT_CARD_STORAGE_KEY, answer);
		if (choice === 'not_now') {
			storage?.setItem(APP_CONNECT_CARD_STORAGE_KEY, answer);
		}
	} catch {
		// Nothing kept: the card is hidden for this run of the wizard only.
	}
}

/**
 * Whether the wizard offers the card: only while it installs a server of the person's own
 * (`integrated`), never in the Timer or Agent apps, and only until it was answered.
 */
export function offersSetupConnectCard(input: {
	integrated: boolean;
	timerApp: boolean;
	agentApp: boolean;
	answered: boolean;
}): boolean {
	return input.integrated === true && !input.timerApp && !input.agentApp && !input.answered;
}
