import { of, Subject, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { ISubscription, IUpcomingBilling } from '../../models/subscription.model';
import {
	apiError,
	cycle,
	noAnswer,
	onDay,
	openDialog,
	plan,
	renderPage,
	storeWith,
	subscription,
	VIEW_PERMISSIONS
} from '../../testing/subscription-fixtures';
import { SubscriptionDetailComponent } from './subscription-detail.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

const EDIT = PermissionsEnum.SUBSCRIPTIONS_EDIT;
const BILL = PermissionsEnum.SUBSCRIPTIONS_BILL;

describe('SubscriptionDetailComponent', () => {
	beforeEach(() => onDay('2026-12-28T12:00:00.000Z'));
	afterEach(() => jest.useRealTimers());

	const changed = () => jest.fn((..._: unknown[]) => of({}));
	function apiMock(record: ISubscription) {
		return {
			subscription: jest.fn((_: string) => of(record)),
			upcoming: jest.fn(() =>
				of<IUpcomingBilling | null>({
					amount: '26.55',
					currency: 'EUR',
					nextBillingAt: '2027-01-01T12:00:00.000Z'
				})
			),
			allPlans: jest.fn((_: object) => of([plan(), plan({ id: 'plan-2', name: 'Pro', billingInterval: 3 })])),
			activate: changed(),
			pause: changed(),
			resume: changed(),
			cancel: changed(),
			undoCancellation: changed(),
			expire: changed(),
			changePlan: jest.fn((..._: unknown[]) => of({ net: '-4.2', settlement: 'DEFERRED', currency: 'EUR' })),
			payCycle: changed(),
			waiveCycle: changed(),
			refundCycle: changed()
		};
	}
	function open(
		overrides: Partial<ISubscription> = {},
		permissions: PermissionsEnum[] = [EDIT, BILL],
		setup: object = {}
	) {
		const record = subscription(overrides);
		const api = apiMock(record);
		const page = renderPage(SubscriptionDetailComponent, { api, id: record.id, permissions, ...setup });
		return { ...page, api, record, dialog: openDialog(), planDialog: openDialog('change-plan-dialog') };
	}

	describe('shows', () => {
		it('who the subscription is for, its state and what comes next', () => {
			const { text } = open({ metadata: { cancelAtPeriodEnd: true } });
			expect(text('title')).toBe('Ada Lovelace');
			expect(text('note')).toBe('Ends on Jan 1, 2027');
			expect(text('plan')).toBe('Coffee club Every month');
			expect(text('quantity')).toBe('2');
			expect(text('period')).toBe('Dec 1, 2026 – Jan 1, 2027');
			expect(text('upcoming')).toBe('€26.55 Jan 1, 2027');
			expect(text('billed')).toBe('3');
		});

		it.each([
			['none when the API says that none comes', {}, of(null), '–'],
			['its day while the API cannot say more', {}, throwError(() => apiError(500)), 'Jan 1, 2027'],
			[
				'none when the API cannot say more and the subscription ends first',
				{ metadata: { cancelAtPeriodEnd: true } },
				throwError(() => apiError(500)),
				'–'
			]
		])('as the next bill %s', (_, overrides, upcoming, shown) => {
			const api = { ...apiMock(subscription(overrides)), upcoming: () => upcoming };
			expect(open(overrides, [], { api }).text('upcoming')).toBe(shown);
		});

		it('a plan change that waits', () => {
			const metadata = { scheduledPlanChange: { planId: 'plan-2', effectiveAt: '2027-01-01T12:00:00.000Z' } };
			expect(open({ metadata }).text('scheduled')).toBe('Moves to Pro on Jan 1, 2027');
		});

		it('when and why it was canceled', () => {
			const { text } = open({
				status: 'CANCELED',
				canceledAt: '2026-12-20T12:00:00.000Z',
				cancelReason: 'Moved away'
			});
			expect(text('canceled')).toBe('Dec 20, 2026 Moved away');
		});

		it('its lines, with the name of what is sold', () => {
			const items = [
				{ id: 'item-1', variantId: 'variant-1', quantity: '2.000000', unitPrice: '14.750000' },
				{ id: 'item-2', variantId: 'variant-9', quantity: '1.500000', unitPrice: '3.000000' }
			];
			expect(open({ items }).rows('lines')).toEqual(['Coffee beans (BEANS-1KG) 2 €14.75', 'Line 2 1.5 €3.00']);
		});

		it('that there is nothing to bill without lines', () => {
			expect(open({ items: [] }).text('no-lines')).toBe('No lines, so there is nothing to bill.');
		});

		it('what became of every bill', () => {
			const billings = [
				cycle({
					status: 'FAILED',
					attemptCount: 2,
					nextRetryAt: '2026-12-30T12:00:00.000Z',
					lastError: 'The card was declined.'
				}),
				cycle({ id: 'cycle-2', status: 'WAIVED', metadata: { waivedReason: 'Goodwill' } }),
				cycle({ id: 'cycle-3', status: 'PAID', paidAt: '2026-10-02T12:00:00.000Z' })
			];
			const { rows } = open({ billings }, []);
			expect(rows('history')).toEqual([
				'Dec 1, 2026 – Jan 1, 2027 €29.50 Failed Next attempt on Dec 30, 2026 The card was declined. Dec 1, 2026 – 2',
				'Dec 1, 2026 – Jan 1, 2027 €29.50 Waived Goodwill Dec 1, 2026 – 0',
				'Dec 1, 2026 – Jan 1, 2027 €29.50 Paid Dec 1, 2026 Oct 2, 2026 0'
			]);
		});

		it('that nothing was billed yet', () => {
			const { find, text } = open();
			expect(text('no-history')).toBe('Nothing has been billed yet.');
			expect(find('heat-map')).toBeNull();
		});

		it('why there is no such subscription', () => {
			const api = { ...apiMock(subscription()), subscription: () => throwError(() => apiError(404)) };
			const { el, find } = renderPage(SubscriptionDetailComponent, { api, id: 'gone' });
			expect(el.textContent).toContain('This does not exist here, or it was removed.');
			expect(find('title')).toBeNull();
		});
	});

	describe('narrows the billing history', () => {
		const billings = Array.from({ length: 24 }, (_, back) => {
			const start = new Date(2026, 11 - back, 10, 12);
			return cycle({ id: `cycle-${back}`, status: 'PAID', periodStart: start.toISOString() });
		});

		it('to a page at a time', () => {
			const { click, rows } = open({ billings });
			expect(rows('history')).toHaveLength(20);
			click('next');
			expect(rows('history')).toHaveLength(4);
		});

		it('to the month picked in the heat map with the keyboard, and back', () => {
			const { click, el, rows, settle, text } = open({ billings });
			document.body.appendChild(el);
			el.querySelector<HTMLElement>('[data-month][tabindex="0"]')?.focus();
			for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowDown']) {
				document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
				settle();
			}
			// A button answers Enter and the space bar with a click.
			expect(document.activeElement?.tagName).toBe('BUTTON');
			(document.activeElement as HTMLElement).click();
			settle();
			expect(text('narrowed')).toBe('Only October 2025 Show all months');
			expect(rows('history')).toHaveLength(1);
			expect(rows('history')[0]).toContain('Oct 10, 2025');
			click('all-months');
			expect(rows('history')).toHaveLength(20);
		});
	});

	describe('offers', () => {
		it('what the state allows', () => {
			expect(open({ status: 'PENDING' }).actions()).toEqual(['activate', 'changePlan', 'cancel', 'expire']);
		});

		it('nothing to a person who may only look', () => {
			const { actions, el, find } = open({ billings: [cycle()] }, []);
			expect(actions()).toEqual([]);
			expect(find('pay-cycle-1')).toBeNull();
			expect(el.querySelector('[data-test="actions"]')).toBeNull();
		});

		it.each([
			['the person may not bill', storeWith([...VIEW_PERMISSIONS, EDIT])],
			['recurring billing is off', storeWith([...VIEW_PERMISSIONS, EDIT, BILL], ['FEATURE_SUBSCRIPTION'])]
		])('no settling of a period where %s', (_, store) => {
			const { actions, find } = open({ billings: [cycle()] }, [], { store });
			expect(actions()).toContain('cancel');
			expect(find('pay-cycle-1')).toBeNull();
			expect(find('waive-cycle-1')).toBeNull();
		});
	});

	describe('changes the subscription it shows', () => {
		it('and says what came of it, with the record read again', () => {
			const { api, click, dialog, record, settle, text } = open({ status: 'PENDING' });
			click('action-activate');
			expect(dialog.text()).toContain('It starts now. A billing run bills it when it is due.');
			dialog.click('confirm');
			settle();
			expect(api.activate).toHaveBeenCalledWith(record);
			expect(text('outcome')).toBe('The subscription is active.');
			expect(api.subscription).toHaveBeenCalledTimes(2);
		});

		it('paused until a day, from the beginning of it', () => {
			const { api, click, dialog, record } = open();
			click('action-pause');
			dialog.type('day', '2026-12-28');
			dialog.click('confirm');
			expect(dialog.text()).toContain('Choose a later day');
			dialog.type('day', '2027-02-01');
			dialog.type('text', 'On holiday');
			dialog.click('confirm');
			expect(api.pause).toHaveBeenCalledWith(record, {
				until: new Date(2027, 1, 1).toISOString(),
				reason: 'On holiday'
			});
		});

		it('canceled when the paid period is over, unless told otherwise', () => {
			const { api, click, dialog, record } = open();
			click('action-cancel');
			expect(dialog.text()).toContain('When the current period is over (Jan 1, 2027)');
			dialog.click('confirm');
			expect(api.cancel).toHaveBeenCalledWith(record, { immediate: false, reason: '' });
			click('action-cancel');
			dialog.mark('choice-NOW');
			dialog.click('confirm');
			expect(api.cancel).toHaveBeenLastCalledWith(record, { immediate: true, reason: '' });
		});

		it('canceled at once when no period runs', () => {
			const { api, click, dialog, record } = open({ status: 'PAUSED' });
			click('action-cancel');
			expect(dialog.find('choice')).toBeNull();
			dialog.click('confirm');
			expect(api.cancel).toHaveBeenCalledWith(record, { immediate: true, reason: '' });
		});

		it.each([
			['resume', { status: 'PAUSED' as const }, 'resume'],
			['undoCancellation', { metadata: { cancelAtPeriodEnd: true } }, 'undoCancellation']
		] as const)('with "%s"', (action, overrides, method) => {
			const { api, click, dialog, record } = open(overrides);
			click(`action-${action}`);
			dialog.click('confirm');
			expect(api[method]).toHaveBeenCalledWith(record);
		});

		it('expired, with the reason that was typed', () => {
			const { api, click, dialog, record } = open();
			click('action-expire');
			expect(dialog.text()).toContain('It ends now and cannot be started again.');
			dialog.type('text', 'Contract ended');
			dialog.click('confirm');
			expect(api.expire).toHaveBeenCalledWith(record, 'Contract ended');
		});

		it('and forgets the bill that no longer comes, also when the API cannot say so', () => {
			const { api, click, dialog, record, settle, text } = open();
			expect(text('upcoming')).toBe('€26.55 Jan 1, 2027');
			api.subscription.mockReturnValue(of({ ...record, version: 8, status: 'CANCELED' }));
			api.upcoming.mockReturnValue(throwError(() => apiError(500)));
			click('action-cancel');
			dialog.click('confirm');
			settle();
			expect(text('upcoming')).toBe('–');
		});

		it('and reads it again when somebody else was faster', () => {
			const { api, click, dialog, settle, text } = open({ status: 'PAUSED' });
			api.resume.mockReturnValue(throwError(() => apiError(412, 'ENTITY_VERSION_CONFLICT')));
			click('action-resume');
			dialog.click('confirm');
			settle();
			expect(dialog.text()).toContain('Somebody changed this in the meantime.');
			expect(api.subscription).toHaveBeenCalledTimes(2);
			expect(text('outcome')).toBe('');
		});
	});

	it('names the day of the subscription as it is now when a refused change is asked again', () => {
		const { api, click, dialog, record, settle } = open();
		api.cancel.mockReturnValueOnce(throwError(() => apiError(412, 'ENTITY_VERSION_CONFLICT')));
		click('action-cancel');
		expect(dialog.text()).toContain('(Jan 1, 2027)');
		const now = { ...record, version: 8, currentPeriodEnd: '2027-02-01T12:00:00.000Z' };
		api.subscription.mockReturnValue(of(now));
		dialog.click('confirm');
		settle();
		expect(dialog.text()).toContain('(Feb 1, 2027)');
		dialog.click('confirm');
		expect(api.cancel).toHaveBeenLastCalledWith(now, { immediate: false, reason: '' });
	});

	describe('settles a period', () => {
		const billings = [cycle(), cycle({ id: 'cycle-2', status: 'PAID' })];

		it('as paid today, without a moment, or on an earlier day', () => {
			const { api, click, dialog } = open({ billings });
			click('pay-cycle-1');
			expect(dialog.text()).toContain('No money is taken from the customer.');
			dialog.click('confirm');
			expect(api.payCycle).toHaveBeenLastCalledWith('cycle-1', undefined);
			click('pay-cycle-1');
			dialog.type('day', '2026-12-20');
			dialog.click('confirm');
			expect(api.payCycle).toHaveBeenLastCalledWith(
				'cycle-1',
				new Date(2026, 11, 20, 23, 59, 59, 999).toISOString()
			);
		});

		it('as waived, for a reason', () => {
			const { api, click, dialog } = open({ billings });
			click('waive-cycle-1');
			dialog.click('confirm');
			expect(api.waiveCycle).not.toHaveBeenCalled();
			dialog.type('text', 'Goodwill');
			dialog.click('confirm');
			expect(api.waiveCycle).toHaveBeenCalledWith('cycle-1', 'Goodwill');
		});

		it('as refunded, saying that the money itself is not sent', () => {
			const { api, click, dialog } = open({ billings });
			click('refund-cycle-2');
			expect(dialog.text()).toContain('€29.50');
			expect(dialog.text()).toContain('The money itself is not sent from here.');
			dialog.click('confirm');
			expect(api.refundCycle).toHaveBeenCalledWith('cycle-2');
		});
	});

	describe('changes the plan', () => {
		it('to another one in the same currency, and says what was settled', () => {
			const { api, click, planDialog, record, settle, text } = open();
			click('action-changePlan');
			expect(api.allPlans).toHaveBeenCalledWith({ isActive: true, currency: 'EUR' });
			planDialog.click('confirm');
			expect(planDialog.find('plan-missing')?.textContent).toContain('Choose a plan');
			expect(api.changePlan).not.toHaveBeenCalled();
			planDialog.choose('plan', 'Pro (Every 3 months)');
			planDialog.click('confirm');
			settle();
			// The quantity is not named: naming it would put it on every line.
			expect(api.changePlan).toHaveBeenCalledWith(
				record,
				{ planId: 'plan-2', effective: 'IMMEDIATE', note: '' },
				expect.stringMatching(/^.{8,255}$/)
			);
			expect(text('outcome')).toBe('The plan is changed. €4.20 is taken off the next bill.');
		});

		it('with another quantity, from the next period', () => {
			const { api, click, planDialog } = open();
			click('action-changePlan');
			planDialog.choose('plan', 'Pro (Every 3 months)');
			planDialog.type('quantity', '0');
			planDialog.click('confirm');
			expect(planDialog.find('quantity-wrong')?.textContent).toContain('Enter a quantity above zero');
			planDialog.type('quantity', '5');
			planDialog.mark('effective-NEXT_PERIOD');
			planDialog.click('confirm');
			expect(api.changePlan.mock.calls[0][1]).toEqual({
				planId: 'plan-2',
				quantity: '5',
				effective: 'NEXT_PERIOD',
				note: ''
			});
		});

		it('says when there is no other plan', () => {
			const { api, click, planDialog } = open();
			api.allPlans.mockReturnValue(of([plan()]));
			click('action-changePlan');
			expect(planDialog.text()).toContain('There is no other plan in EUR to move to.');
			expect(planDialog.find('confirm')).toBeNull();
		});

		it('and stays open until that is answered, so that its key is not lost', () => {
			const { api, click, planDialog } = open();
			const answer = new Subject<never>();
			api.changePlan.mockReturnValue(answer);
			click('action-changePlan');
			planDialog.choose('plan', 'Pro (Every 3 months)');
			planDialog.click('confirm');
			planDialog.click('cancel');
			planDialog.escape();
			expect(planDialog.root()).not.toBeNull();
			answer.error(noAnswer());
			planDialog.click('cancel');
			expect(planDialog.root()).toBeNull();
		});

		it('repeats a change that got no answer under the same key', () => {
			const { api, click, planDialog } = open();
			api.changePlan.mockReturnValue(throwError(() => ({ status: 0 })));
			click('action-changePlan');
			planDialog.choose('plan', 'Pro (Every 3 months)');
			planDialog.click('confirm');
			planDialog.click('confirm');
			const [first, second] = api.changePlan.mock.calls.map((call) => call[2]);
			expect(second).toBe(first);
			expect(planDialog.text()).toContain('There was no answer, so it may have been saved.');
		});

		it('repeats it word for word when it was made after all, for the page shows its outcome by then', () => {
			const { api, click, planDialog, record, settle } = open();
			api.changePlan.mockReturnValue(throwError(() => ({ status: 0 })));
			api.subscription.mockReturnValue(of({ ...record, version: 8, planId: 'plan-2', quantity: '5.000000' }));
			// The plan it leaves is no longer offered, so the chosen one is all there is to move to.
			api.allPlans.mockReturnValue(of([plan({ id: 'plan-2', name: 'Pro', billingInterval: 3 })]));
			click('action-changePlan');
			planDialog.choose('plan', 'Pro (Every 3 months)');
			planDialog.type('quantity', '5');
			planDialog.click('confirm');
			settle();
			expect(planDialog.text()).not.toContain('There is no other plan');
			planDialog.click('confirm');
			const [[, body, key], [, again, sameKey]] = api.changePlan.mock.calls as [unknown, object, string][];
			expect(body).toMatchObject({ planId: 'plan-2', quantity: '5' });
			expect(again).toEqual(body);
			expect(sameKey).toBe(key);
		});

		it('leaves a quantity alone that somebody else changed while the dialog was open', () => {
			const { api, click, planDialog, record, settle } = open();
			api.changePlan.mockReturnValue(throwError(() => apiError(409, 'ENTITY_VERSION_CONFLICT')));
			api.subscription.mockReturnValue(of({ ...record, version: 8, quantity: '5.000000' }));
			click('action-changePlan');
			planDialog.choose('plan', 'Pro (Every 3 months)');
			planDialog.click('confirm');
			settle();
			planDialog.click('confirm');
			const [seen, body] = api.changePlan.mock.calls[1];
			expect(seen).toMatchObject({ version: 8 });
			expect(body).not.toHaveProperty('quantity');
		});
	});
});
