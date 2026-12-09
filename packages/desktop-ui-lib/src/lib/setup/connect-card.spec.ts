// cspell:ignore licen LICEN
import { readFileSync } from 'fs';
import { join } from 'path';
import {
	APP_CONNECT_CARD_STORAGE_KEY,
	answerSetupConnectCard,
	offersSetupConnectCard,
	SETUP_CONNECT_BENEFITS,
	SETUP_CONNECT_CARD_STORAGE_KEY,
	setupConnectCardAnswered,
	SetupKeyValueStore
} from './connect-card';

function memoryStorage(): SetupKeyValueStore & { data: Map<string, string> } {
	const data = new Map<string, string>();
	return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
}

/** The optional "Connect to Ever Platform" card of the setup wizard: who is offered it, and only once. */
describe('setup wizard: the optional connect card', () => {
	it("is offered while the wizard installs a server of the person's own, until it is answered", () => {
		expect(offersSetupConnectCard({ integrated: true, timerApp: false, agentApp: false, answered: false })).toBe(
			true
		);
		expect(offersSetupConnectCard({ integrated: true, timerApp: false, agentApp: false, answered: true })).toBe(
			false
		);
	});

	it('is never offered where the app connects to a server somebody else runs', () => {
		// A custom server or Ever's live server: not this person's installation.
		expect(offersSetupConnectCard({ integrated: false, timerApp: false, agentApp: false, answered: false })).toBe(
			false
		);
		// The Timer and Agent apps are for members of somebody's workspace.
		expect(offersSetupConnectCard({ integrated: true, timerApp: true, agentApp: false, answered: false })).toBe(
			false
		);
		expect(offersSetupConnectCard({ integrated: true, timerApp: false, agentApp: true, answered: false })).toBe(
			false
		);
	});

	it.each(['connect', 'not_now'] as const)('"%s" is remembered: the card is shown once', (choice) => {
		const storage = memoryStorage();
		expect(setupConnectCardAnswered(storage)).toBe(false);
		answerSetupConnectCard(storage, choice, 1_800_000_000_000);
		expect(setupConnectCardAnswered(storage)).toBe(true);
		expect(JSON.parse(storage.data.get(SETUP_CONNECT_CARD_STORAGE_KEY) ?? '{}')).toEqual({
			choice,
			at: 1_800_000_000_000
		});
	});

	it('works without storage, and with storage that refuses', () => {
		expect(setupConnectCardAnswered(null)).toBe(false);
		expect(() => answerSetupConnectCard(null, 'not_now', 1)).not.toThrow();
		const refusing: SetupKeyValueStore = {
			getItem: () => {
				throw new Error('denied');
			},
			setItem: () => {
				throw new Error('denied');
			}
		};
		expect(setupConnectCardAnswered(refusing)).toBe(false);
		expect(() => answerSetupConnectCard(refusing, 'connect', 1)).not.toThrow();
	});

	it('"Not now" also answers the app\'s own first-run card; "Connect after setup" leaves it to offer Connect', () => {
		const later = memoryStorage();
		answerSetupConnectCard(later, 'connect', 1);
		expect(later.data.has(APP_CONNECT_CARD_STORAGE_KEY)).toBe(false);
		const no = memoryStorage();
		answerSetupConnectCard(no, 'not_now', 1);
		expect(no.data.has(APP_CONNECT_CARD_STORAGE_KEY)).toBe(true);
	});

	/** The wizard is core code: the egress audit holds it to naming no Ever host. */
	it('names no address and opens nothing, and the card lists the five benefits', () => {
		expect(readFileSync(join(__dirname, 'connect-card.ts'), 'utf8')).not.toMatch(/https?:\/\/|ever\.co/);
		const component = readFileSync(join(__dirname, 'setup.component.ts'), 'utf8');
		const answer = component.slice(
			component.indexOf('answerConnectCard(choice'),
			component.indexOf('getInputType()')
		);
		expect(answer).toContain('answerSetupConnectCard(');
		expect(answer).not.toMatch(/openLink|open_browser|ipcRenderer/);
		expect(SETUP_CONNECT_BENEFITS).toHaveLength(5);
	});

	/** The owner's rule: setup asks for nothing. The card has two buttons and no field. */
	it('the wizard has no licence-key or connect-code field, and the card disables nothing', () => {
		const html = readFileSync(join(__dirname, 'setup.component.html'), 'utf8');
		const start = html.indexOf('data-test="setup-connect-card"');
		expect(start).toBeGreaterThan(-1);
		const card = html.slice(
			html.lastIndexOf('@if (showConnectCard)', start),
			html.indexOf('<!-- /connect card -->', start)
		);
		expect(card).toContain("answerConnectCard('connect')");
		expect(card).toContain("answerConnectCard('not_now')");
		expect(card).not.toMatch(/<input|<textarea|<nb-select|ngModel|\[disabled\]/);
		// Nowhere in the wizard is a licence or a connect code asked for.
		expect(html).not.toMatch(/licen[cs]e[\s_-]*key|connect[\s_-]*code|LICEN[CS]E_KEY/i);
		// Nothing of the wizard is bound to the card's state: no button waits for an answer.
		const rest = html.replace(card, '');
		expect(rest).not.toMatch(/showConnectCard|connectCardAnswered/);
	});

	it('every string of the card is in the English catalogue', () => {
		const en = JSON.parse(
			readFileSync(join(__dirname, '../../../../ui-core/i18n/assets/i18n/en.json'), 'utf8')
		) as { TIMER_TRACKER: { SETUP: { CONNECT_CARD?: Record<string, string> } } };
		const card = en.TIMER_TRACKER.SETUP.CONNECT_CARD ?? {};
		for (const key of [
			'TITLE',
			'OPTIONAL',
			'LEAD',
			'CONNECT',
			'NOT_NOW',
			'LATER',
			...SETUP_CONNECT_BENEFITS.map((benefit) => benefit.split('.').pop() as string)
		]) {
			expect(typeof card[key]).toBe('string');
			expect(card[key].length).toBeGreaterThan(0);
			expect(card[key]).not.toMatch(/ever\.co|gauzy\.co|https?:/i);
		}
	});
});
