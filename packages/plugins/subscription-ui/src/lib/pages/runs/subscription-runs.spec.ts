import { of, Subject, throwError } from 'rxjs';
import { OperationStatus, PermissionsEnum } from '@gauzy/contracts';
import { IRunLine, IRunOperation, IRunRequest } from '../../models/subscription.model';
import {
	apiError,
	billingRun,
	noAnswer,
	onDay,
	openDialog,
	pageOf,
	plan,
	renderPage,
	runLine,
	runPreview,
	storeWith,
	VIEW_PERMISSIONS
} from '../../testing/subscription-fixtures';
import { SubscriptionRunHistoryComponent } from './subscription-run-history.component';
import { SubscriptionRunsPageComponent } from './subscription-runs-page.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

const BILL = PermissionsEnum.SUBSCRIPTIONS_BILL;
const OPERATIONS = PermissionsEnum.OPERATIONS_VIEW;

describe('SubscriptionRunsPageComponent', () => {
	beforeEach(() => onDay('2026-12-28T12:00:00.000Z'));
	afterEach(() => jest.useRealTimers());

	const found = runPreview({
		lines: [
			runLine(),
			runLine({
				subscriptionId: 'subscription-2',
				customerId: 'customer-2',
				decision: 'HOLD',
				reason: 'SUBSCRIPTION_RETRY_PENDING',
				message: 'The API says it differently.'
			}),
			runLine({
				subscriptionId: '5f3c9a10-1',
				customerId: 'customer-9',
				decision: 'REFUSE',
				reason: 'SOMETHING_NEW',
				message: 'The price is not known.',
				amount: undefined,
				currency: undefined
			}),
			runLine({ subscriptionId: 'subscription-4', decision: 'EXPIRE', amount: undefined, currency: undefined })
		]
	});
	const apiMock = () => {
		const calls: string[] = [];
		return {
			calls,
			allPlans: jest.fn(() => of([plan(), plan({ id: 'plan-2', name: 'Pro' })])),
			previewRun: jest.fn((_: IRunRequest) => {
				calls.push('preview');
				return of(found);
			}),
			startRun: jest.fn((_: IRunRequest, __: string) => {
				calls.push('start');
				return of({ operationId: 'run-1' });
			}),
			runs: jest.fn(() => of(pageOf<IRunOperation>())),
			run: jest.fn((_: string) => of(billingRun()))
		};
	};
	function open(permissions = [BILL], api = apiMock(), store?: object) {
		const page = renderPage(SubscriptionRunsPageComponent, { api, permissions, store });
		const preview = () => {
			page.find('run-form')?.dispatchEvent(new Event('submit'));
			page.settle();
		};
		return { ...page, api, dialog: openDialog(), preview };
	}

	it('starts a run only after its preview, and only what the preview showed', () => {
		const { api, click, dialog, find, preview, text } = open();
		expect(find('start')).toBeNull();
		preview();
		expect(api.previewRun).toHaveBeenCalledWith({ asOf: undefined, planId: undefined, limit: 200 });
		expect(text('summary')).toBe('Subscriptions in the run: 2. Would fail: 0. Total: €29.50.');
		click('start');
		expect(dialog.text()).toContain('Subscriptions in the run: 2. Would fail: 0. Total: €29.50.');
		expect(api.startRun).not.toHaveBeenCalled();
		dialog.click('confirm');
		expect(api.calls).toEqual(['preview', 'start']);
		expect(api.startRun).toHaveBeenCalledWith(
			{ asOf: found.asOf, subscriptionIds: ['subscription-1', 'subscription-4'] },
			expect.stringMatching(/^.{8,255}$/)
		);
	});

	it('keeps its question open until the start is answered, so that no other run comes in between', () => {
		const answer = new Subject<{ operationId: string }>();
		const api = apiMock();
		api.startRun.mockReturnValue(answer);
		const { click, dialog, preview } = open([BILL], api);
		preview();
		click('start');
		dialog.click('confirm');
		expect(dialog.find('cancel')?.getAttribute('aria-disabled')).toBe('true');
		dialog.click('cancel');
		dialog.escape();
		expect(dialog.root()).not.toBeNull();
		answer.error(noAnswer());
		dialog.escape();
		expect(dialog.root()).toBeNull();
	});

	it('asks for a new preview after a start', () => {
		const { click, dialog, find, preview, settle, text } = open();
		preview();
		click('start');
		dialog.click('confirm');
		settle();
		expect(find('start')).toBeNull();
		expect(find('run-preview')).toBeNull();
		expect(text('started')).toBe('The run has started. The subscriptions show what it billed.');
	});

	it('starts another run under another key, also when it bills the same subscriptions for a day that is over', () => {
		const { api, click, dialog, preview, type } = open();
		type('day', '2026-12-20');
		for (let run = 0; run < 2; run++) {
			preview();
			click('start');
			dialog.click('confirm');
		}
		const [first, second] = api.startRun.mock.calls;
		expect(second[0]).toEqual(first[0]);
		expect(second[1]).not.toBe(first[1]);
	});

	it('drops the preview when the day or the plan changes, for it no longer says what would be billed', () => {
		const { api, choose, find, preview, type } = open();
		preview();
		expect(find('start')).not.toBeNull();
		type('day', '2026-12-20');
		expect(find('start')).toBeNull();
		preview();
		expect(api.previewRun).toHaveBeenLastCalledWith({
			asOf: new Date(2026, 11, 20, 23, 59, 59, 999).toISOString(),
			planId: undefined,
			limit: 200
		});
		choose('plan', 'Pro');
		expect(find('start')).toBeNull();
		preview();
		expect(api.previewRun.mock.calls.at(-1)?.[0]).toMatchObject({ planId: 'plan-2' });
	});

	it('says of each subscription what would happen to it, and why', () => {
		const { preview, rows } = open();
		preview();
		expect(rows('lines')).toEqual([
			'Ada Lovelace Coffee club Will be billed Dec 1, 2026 – Jan 1, 2027 €29.50',
			'Grace Hopper Coffee club Waits The next attempt is planned for later Dec 1, 2026 – Jan 1, 2027 €29.50',
			'Subscription 5f3c9a10 Coffee club Cannot be billed The price is not known. Dec 1, 2026 – Jan 1, 2027 –',
			'Ada Lovelace Coffee club Will expire Dec 1, 2026 – Jan 1, 2027 –'
		]);
	});

	it('says that there are more when as many are due as a run takes, whatever waits beside them', () => {
		const lines = (count: number, overrides: Partial<IRunLine>) =>
			Array.from({ length: count }, (_, index) =>
				runLine({ ...overrides, subscriptionId: `${overrides.decision}-${index}` })
			);
		const waiting = lines(150, { decision: 'HOLD', reason: 'SUBSCRIPTION_INVOICE_OPEN' });
		const refused = lines(1, { decision: 'REFUSE', reason: 'SUBSCRIPTION_ITEMS_REQUIRED' });
		const api = apiMock();
		const { find, preview, text } = open([BILL], api);
		api.previewRun.mockReturnValue(
			of(runPreview({ lines: [...lines(198, { decision: 'BILL' }), ...waiting, ...refused] }))
		);
		preview();
		expect(find('more')).toBeNull();
		api.previewRun.mockReturnValue(
			of(runPreview({ lines: [...lines(199, { decision: 'BILL' }), ...waiting, ...refused] }))
		);
		preview();
		expect(text('more')).toBe('Only the first 200 are shown. Run it again for the rest.');
	});

	it('also runs what would fail or only ends a pause, for a run records the one and does the other', () => {
		const api = apiMock();
		const lines = [
			runLine({ decision: 'FAIL', reason: 'SUBSCRIPTION_ITEMS_REQUIRED' }),
			runLine({
				subscriptionId: 'subscription-2',
				decision: 'SKIP',
				reason: 'SUBSCRIPTION_NOT_DUE',
				resumes: true
			}),
			runLine({ subscriptionId: 'subscription-3', decision: 'SKIP', reason: 'SUBSCRIPTION_NOT_DUE' })
		];
		api.previewRun.mockReturnValue(of(runPreview({ lines, totals: [] })));
		const { click, dialog, preview, rows, text } = open([BILL], api);
		preview();
		expect(text('summary')).toBe('Subscriptions in the run: 2. Would fail: 1. Total: –.');
		expect(rows('lines').map((row) => row.includes('Its pause ends with the run'))).toEqual([false, true, false]);
		click('start');
		dialog.click('confirm');
		expect(api.startRun.mock.calls[0][0].subscriptionIds).toEqual(['subscription-1', 'subscription-2']);
	});

	it('offers no start when there is nothing to bill', () => {
		const api = apiMock();
		api.previewRun.mockReturnValue(of(runPreview({ lines: [runLine({ decision: 'HOLD' })], totals: [] })));
		const page = open([BILL], api);
		page.preview();
		expect(page.text('summary')).toBe('Nothing here can be billed now.');
		expect(page.find('start')).toBeNull();
		api.previewRun.mockReturnValue(of(runPreview({ lines: [], totals: [] })));
		page.preview();
		expect(page.text('nothing-due')).toBe('No subscription is due.');
	});

	it('takes no day in the future', async () => {
		const { api, fixture, preview, text, type } = open();
		await fixture.whenStable();
		type('day', '2027-01-05');
		expect(text('day-wrong')).toBe('The day cannot be in the future');
		preview();
		expect(api.previewRun).not.toHaveBeenCalled();
	});

	it('repeats a start that got no answer under the same key, and says when another run is under way', () => {
		const { api, click, dialog, preview } = open();
		api.startRun.mockReturnValueOnce(throwError(() => noAnswer()));
		api.startRun.mockReturnValueOnce(throwError(() => apiError(409, 'SUBSCRIPTION_BILLING_RUN_IN_PROGRESS')));
		preview();
		click('start');
		dialog.click('confirm');
		dialog.click('confirm');
		const [first, second] = api.startRun.mock.calls.map((call) => call[1]);
		expect(second).toBe(first);
		expect(dialog.text()).toContain('Another billing run is still under way.');
	});

	it('shows the past runs to a person who may see operations, and reads them again after a start', () => {
		const { api, click, dialog, find, preview, settle, text } = open([BILL, OPERATIONS]);
		expect(text('no-runs')).toBe('No billing runs yet.');
		expect(find('history-hidden')).toBeNull();
		preview();
		click('start');
		dialog.click('confirm');
		settle();
		expect(api.runs).toHaveBeenCalledTimes(2);
		expect(text('started')).toBe('The run has started. It is the first one in the list below.');
	});

	it('says plainly why there is no history without that permission, and asks for none', () => {
		const { api, text } = open([BILL]);
		expect(text('history-hidden')).toBe(
			'You need permission to view operations to see past runs and how far a run is.'
		);
		expect(api.runs).not.toHaveBeenCalled();
	});

	it('offers nothing where recurring billing is off', () => {
		const store = storeWith([...VIEW_PERMISSIONS, BILL, OPERATIONS], ['FEATURE_SUBSCRIPTION']);
		const { api, find, text } = open([], apiMock(), store);
		expect(text('billing-off')).toBe('Recurring billing is switched off here, or you may not bill.');
		expect(find('run-form')).toBeNull();
		expect(api.runs).not.toHaveBeenCalled();
	});
});

describe('SubscriptionRunHistoryComponent', () => {
	beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-28T12:00:00.000Z') }));
	afterEach(() => jest.useRealTimers());

	const finished = billingRun(
		{ id: 'run-2' },
		{
			examined: 6,
			billed: 3,
			failed: 1,
			skipped: 1,
			held: 1,
			failures: [{ subscriptionId: '8b1e4d27-1', errorCode: 'CARD_DECLINED', message: 'The card was declined.' }]
		}
	);
	const running = billingRun({
		status: OperationStatus.RUNNING,
		steps: [{ name: 'select', output: { subscriptionIds: ['a', 'b', 'c', 'd'] } }] as never,
		state: { variables: { billingOutcomes: [{ subscriptionId: 'a' }] } } as never
	});
	function open(api: object) {
		return renderPage(SubscriptionRunHistoryComponent, { api, permissions: [OPERATIONS] });
	}

	it('says what each run came to', () => {
		const { rows } = open({ runs: () => of(pageOf(finished)) });
		expect(rows('runs')).toHaveLength(1);
		expect(rows('runs')[0]).toMatch(/Dec 28, 2026.* Finished 3 2 1 Show failures$/);
	});

	it('opens the failures of a run, each with a link to its subscription', () => {
		const { click, find, text } = open({ runs: () => of(pageOf(finished)) });
		expect(find('failures-run-2')?.getAttribute('aria-expanded')).toBe('false');
		click('failures-run-2');
		expect(text('failures-of-run-2')).toBe('Subscription 8b1e4d27 The card was declined.');
		expect(find('failures-of-run-2')?.querySelector('a')?.getAttribute('href')).toBe(
			'/pages/sales/subscriptions/8b1e4d27-1'
		);
		expect(find('failures-run-2')?.getAttribute('aria-expanded')).toBe('true');
		click('failures-run-2');
		expect(find('failures-of-run-2')).toBeNull();
	});

	it('says why a run stopped', () => {
		const run = billingRun({ status: OperationStatus.FAILED, lastError: '{"message":"The database went away."}' });
		expect(open({ runs: () => of(pageOf(run)) }).rows('runs')[0]).toContain('Failed The database went away.');
	});

	it('follows a run under way until it is through', () => {
		const answers = [running, running, finished];
		const api = { runs: jest.fn(() => of(pageOf(answers.shift() ?? finished))), run: jest.fn(() => of(running)) };
		const { find, settle, text } = open(api);
		const wait = (ms: number) => {
			jest.advanceTimersByTime(ms);
			settle();
		};
		expect(api.run).toHaveBeenCalledWith('run-1');
		expect(text('progress')).toBe('1 of 4');
		wait(3000);
		expect(api.runs).toHaveBeenCalledTimes(2);
		wait(3000);
		expect(find('progress')).toBeNull();
		wait(30000);
		expect(api.runs).toHaveBeenCalledTimes(3);
	});

	it('goes on following a run after an answer that did not come, and stops when it is refused', () => {
		const answers = [
			of(pageOf(running)),
			throwError(() => noAnswer()),
			throwError(() => apiError(503)),
			of(pageOf(running)),
			throwError(() => apiError(403))
		];
		const api = { runs: jest.fn(() => answers.shift() ?? of(pageOf(finished))), run: jest.fn(() => of(running)) };
		const { el, settle, text } = open(api);
		jest.advanceTimersByTime(6000);
		settle();
		expect(api.runs).toHaveBeenCalledTimes(3);
		expect(text('progress')).toBe('1 of 4');
		jest.advanceTimersByTime(3000);
		settle();
		expect(el.textContent).not.toContain('This could not be loaded.');
		jest.advanceTimersByTime(30000);
		expect(api.runs).toHaveBeenCalledTimes(5);
	});

	it('waits for a slow answer instead of asking again over it', () => {
		const slow = new Subject<never>();
		const answers = [of(pageOf(running)), slow];
		const api = { runs: jest.fn(() => answers.shift() ?? of(pageOf(finished))), run: jest.fn(() => of(running)) };
		open(api);
		jest.advanceTimersByTime(30000);
		expect(api.runs).toHaveBeenCalledTimes(2);
	});

	it('asks nothing more once the page is left', () => {
		const api = { runs: jest.fn(() => of(pageOf(running))), run: () => of(running) };
		open(api).fixture.destroy();
		jest.advanceTimersByTime(30000);
		expect(api.runs).toHaveBeenCalledTimes(1);
	});

	it('says why there is nothing to see', () => {
		const { el } = open({ runs: () => throwError(() => apiError(403)) });
		expect(el.textContent).toContain('You do not have permission to see this.');
	});
});
