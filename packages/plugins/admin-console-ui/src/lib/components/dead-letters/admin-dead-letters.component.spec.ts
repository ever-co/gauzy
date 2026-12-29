// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	PermissionsService: class PermissionsService {}
}));

import { By } from '@angular/platform-browser';
import { NbSelectComponent } from '@nebular/theme';
import { of, Subject, throwError } from 'rxjs';
import { DeadLetterStatus } from '@gauzy/contracts';
import { IConsoleBulkResult, IConsoleDeadLettersQuery } from '../../models/admin-console.model';
import {
	apiError,
	bulkResult,
	letter,
	openDialog,
	OPERATOR_ID,
	renderPage,
	textOf
} from '../../testing/console-fixtures';
import { AdminDeadLettersComponent } from './admin-dead-letters.component';

describe('AdminDeadLettersComponent', () => {
	const api = {
		deadLetters: jest.fn(),
		deadLetter: jest.fn(),
		replayDeadLetters: jest.fn(),
		discardDeadLetters: jest.fn()
	};

	const discarded = letter('c', {
		status: DeadLetterStatus.DISCARDED,
		discardedAt: '2026-12-20T08:00:00.000Z',
		discardedReason: 'Sent by hand',
		discardedByUserId: OPERATOR_ID
	});

	beforeEach(() => {
		jest.resetAllMocks();
		api.deadLetters.mockReturnValue(of({ items: [letter('a'), letter('b'), discarded], total: 3 }));
		api.deadLetter.mockReturnValue(of({ ...letter('a'), payload: { to: 'someone' }, metadata: null }));
	});

	const toastr = { danger: jest.fn() };

	function render() {
		const page = renderPage(AdminDeadLettersComponent, { api, toastr });
		const box = (id: string) =>
			page.el.querySelector<HTMLInputElement>(`[data-test="letter-${id}"] input[type="checkbox"]`);
		const settle = async () => {
			page.fixture.detectChanges();
			await page.fixture.whenStable();
			page.fixture.detectChanges();
		};
		return {
			...page,
			box,
			settle,
			pick: (...ids: string[]) => {
				for (const id of ids) box(id)?.click();
				page.fixture.detectChanges();
			},
			lastQuery: () => api.deadLetters.mock.calls.at(-1)?.[0]
		};
	}

	it('opens with the ones nobody decided on yet', () => {
		const { text, lastQuery } = render();
		expect(lastQuery()).toMatchObject({ status: 'NEW', limit: 50, offset: 0 });
		expect(text('letter-a')).toContain('send-a mail New');
		expect(text('letter-a')).toContain('5 1.4 kB SMTP server refused the message');
	});

	it('replays the ones selected, by their ids', async () => {
		api.replayDeadLetters.mockReturnValue(of(bulkResult({ total: 2, succeededCount: 2 })));
		const { pick, click, settle, text } = render();
		pick('a', 'b');
		expect(text('selection')).toContain('Selected: 2');
		click('replay');
		await settle();
		expect(openDialog().text()).toContain('Replay failed jobs: 2');
		expect(openDialog().find('reason')).toBeNull();
		openDialog().click('confirm');
		await settle();
		expect(api.replayDeadLetters).toHaveBeenCalledWith(['a', 'b']);
		expect(text('outcome')).toBe('Replayed: 2');
		expect(api.deadLetters).toHaveBeenCalledTimes(2);
		expect(text('selection')).toContain('Select all');
	});

	it('discards only with a reason, and sends it with the ids', async () => {
		api.discardDeadLetters.mockReturnValue(of(bulkResult()));
		const { pick, click, settle, text } = render();
		pick('b');
		click('discard');
		await settle();
		openDialog().type('   ');
		openDialog().click('confirm');
		await settle();
		expect(api.discardDeadLetters).not.toHaveBeenCalled();
		expect(openDialog().text()).toContain('Enter a reason');
		expect(openDialog().find('reason')?.getAttribute('maxlength')).toBe('255');

		openDialog().type('Sent by hand');
		openDialog().click('confirm');
		await settle();
		expect(api.discardDeadLetters).toHaveBeenCalledWith(['b'], 'Sent by hand');
		expect(text('outcome')).toBe('Discarded: 1');
	});

	it('names the ones that were refused, why, and keeps them selected', async () => {
		api.replayDeadLetters.mockReturnValue(
			of(
				bulkResult({
					total: 2,
					failedCount: 1,
					failed: [{ index: 1, id: 'b', code: 'JOB_DEAD_LETTER_STATE_INVALID', message: 'Already replayed.' }]
				})
			)
		);
		const { pick, click, settle, text, box } = render();
		pick('a', 'b');
		click('replay');
		await settle();
		openDialog().click('confirm');
		await settle();
		expect(text('outcome')).toBe('Replayed: 1 send-b : Already replayed or discarded');
		expect([box('a')?.checked, box('b')?.checked]).toEqual([false, true]);
	});

	it('keeps the dialog open when every one was refused, and reads the list again behind it', async () => {
		api.replayDeadLetters.mockReturnValue(
			throwError(() => apiError(503, 'SERVICE_UNAVAILABLE', 'No queue store.'))
		);
		const { pick, click, settle, find } = render();
		pick('a');
		click('replay');
		await settle();
		openDialog().click('confirm');
		await settle();
		expect(textOf(openDialog().find('problem'))).toBe(
			'Its queue cannot be reached now, try again later No queue store.'
		);
		expect(api.deadLetters).toHaveBeenCalledTimes(2);
		expect(find('outcome')).toBeNull();
		expect(toastr.danger).not.toHaveBeenCalled();
	});

	it('still says what became of them when the dialog was closed before the API answered', async () => {
		const answer = new Subject<IConsoleBulkResult>();
		api.replayDeadLetters.mockReturnValue(answer);
		const { pick, click, settle, text } = render();
		pick('a');
		click('replay');
		await settle();
		openDialog().click('confirm');
		openDialog().click('confirm');
		await settle();
		expect(openDialog().find('confirm')?.getAttribute('aria-disabled')).toBe('true');
		openDialog().click('cancel');
		answer.next(bulkResult());
		await settle();
		expect(openDialog().dialog).toBeNull();
		expect(api.replayDeadLetters).toHaveBeenCalledTimes(1);
		expect(text('outcome')).toBe('Replayed: 1');
	});

	it('says that it failed when the dialog was closed before the API refused, and only then', async () => {
		const answer = new Subject<IConsoleBulkResult>();
		api.replayDeadLetters.mockReturnValue(answer);
		const { pick, click, settle, find } = render();
		pick('a');
		click('replay');
		await settle();
		openDialog().click('confirm');
		openDialog().click('cancel');
		await settle();
		answer.error(apiError(503, 'SERVICE_UNAVAILABLE'));
		await settle();
		expect(toastr.danger).toHaveBeenCalledWith(
			'ADMIN_CONSOLE.ERRORS.QUEUE_UNAVAILABLE',
			'ADMIN_CONSOLE.DEAD_LETTERS.REPLAY'
		);
		expect(find('outcome')).toBeNull();
		expect(api.deadLetters).toHaveBeenCalledTimes(2);
	});

	it('offers a decision only on a new one, and none before something is selected', async () => {
		const { box, click, settle, find } = render();
		expect(box('c')).toBeNull();
		expect(find('replay')?.getAttribute('aria-disabled')).toBe('true');
		click('replay');
		await settle();
		expect(openDialog().dialog).toBeNull();
	});

	it('selects every new one of the page at once, and says when only some are selected', () => {
		const { click, find, pick, box } = render();
		click('pick-all');
		expect([box('a')?.checked, box('b')?.checked]).toEqual([true, true]);
		pick('a');
		const all = find('pick-all') as HTMLInputElement;
		expect([all.checked, all.indeterminate]).toEqual([false, true]);
	});

	it('loads the payload of one when it is opened, and closes it again', () => {
		const { el, find, text, fixture } = render();
		expect(api.deadLetter).not.toHaveBeenCalled();
		const toggle = el.querySelector<HTMLButtonElement>('[data-test="letter-a"] .row-actions button');
		toggle?.click();
		fixture.detectChanges();
		expect(api.deadLetter).toHaveBeenCalledWith('a');
		expect(toggle?.getAttribute('aria-expanded')).toBe('true');
		expect(text('letter-details')).toContain('Data of the job (1.4 kB)');
		expect(text('payload')).toBe('{ "to": "someone" }');
		toggle?.click();
		fixture.detectChanges();
		expect(find('letter-details')).toBeNull();
	});

	it('shows what became of one that was discarded, and who did it', () => {
		const { el, text, fixture } = render();
		el.querySelector<HTMLButtonElement>('[data-test="letter-c"] .row-actions button')?.click();
		fixture.detectChanges();
		expect(text('discarded')).toMatch(/^Discarded on .+ You Sent by hand$/);
	});

	it('shows when one was replayed, and that another operator did it', () => {
		const replayed = letter('d', {
			status: DeadLetterStatus.REPLAYED,
			replayedAt: '2026-12-20T08:00:00.000Z',
			replayedByUserId: 'somebody-else'
		});
		api.deadLetters.mockReturnValue(of({ items: [replayed], total: 1 }));
		const { el, text, fixture } = render();
		el.querySelector<HTMLButtonElement>('[data-test="letter-d"] .row-actions button')?.click();
		fixture.detectChanges();
		expect(text('replayed')).toMatch(/^Replayed on .+ Another operator$/);
	});

	it('filters by state, queue, job and days, and drops a selection made on other rows', () => {
		const { fixture, find, lastQuery, pick, text } = render();
		pick('a');
		fixture.debugElement
			.query(By.directive(NbSelectComponent))
			.triggerEventHandler('selectedChange', DeadLetterStatus.REPLAYED);
		for (const [test, value] of [
			['queue-name', ' mail '],
			['job-name', 'send'],
			['from', '2026-12-01'],
			['to', '2026-12-02']
		]) {
			const field = find(test) as HTMLInputElement;
			field.value = value;
			field.dispatchEvent(new Event('input'));
		}
		find('apply-filters')?.closest('form')?.dispatchEvent(new Event('submit'));
		fixture.detectChanges();
		expect(lastQuery()).toEqual({
			status: 'REPLAYED',
			queueName: 'mail',
			jobName: 'send',
			failedAfter: new Date(2026, 11, 1),
			failedBefore: new Date(2026, 11, 3),
			limit: 50,
			offset: 0
		});
		expect(text('selection')).toContain('Select all');
	});

	it('turns the page of the list on screen, not of a filter typed and not applied', () => {
		api.deadLetters.mockReturnValue(of({ items: [letter('a')], total: 120 }));
		const { click, find, lastQuery } = render();
		const queue = find('queue-name') as HTMLInputElement;
		queue.value = 'mail';
		queue.dispatchEvent(new Event('input'));
		click('next');
		expect(lastQuery()).toMatchObject({ queueName: '', offset: 50 });
		expect(find('clear-filters')).toBeNull();
	});

	it('names the rows on screen while the next page is read and when it fails, and tries that page again', () => {
		api.deadLetters.mockReturnValue(of({ items: [letter('a')], total: 120 }));
		const { click, text, find, lastQuery } = render();
		const answer = new Subject<never>();
		api.deadLetters.mockReturnValue(answer);
		click('next');
		expect(text('range')).toBe('1–50 of 120');
		answer.error(apiError(500));
		click('next');
		expect(find('letter-a')).not.toBeNull();
		expect(text('range')).toBe('1–50 of 120');
		expect(lastQuery().offset).toBe(50);
		api.deadLetters.mockReturnValue(of({ items: [letter('b')], total: 120 }));
		click('refresh');
		expect(lastQuery().offset).toBe(50);
		expect(text('range')).toBe('51–100 of 120');
	});

	describe('on the last page of a list that became shorter', () => {
		/** The list as the API answers it: a row of its own on every page, and none beyond its end. */
		function listOf(total: number) {
			api.deadLetters.mockImplementation(({ offset = 0 }: IConsoleDeadLettersQuery) =>
				of({ items: offset < total ? [letter(`at-${offset}`)] : [], total })
			);
		}

		it('goes back a page when it was decided on whole', async () => {
			listOf(51);
			api.discardDeadLetters.mockImplementation(() => {
				listOf(50);
				return of(bulkResult());
			});
			const { click, pick, settle, find, text } = render();
			click('next');
			expect(text('range')).toBe('51–51 of 51');
			pick('at-50');
			click('discard');
			await settle();
			openDialog().type('Sent by hand');
			openDialog().click('confirm');
			await settle();
			expect(find('letter-at-0')).not.toBeNull();
			expect(text('range')).toBe('1–50 of 50');
			expect(text('outcome')).toBe('Discarded: 1');
		});

		it('goes back when somebody else decided on its rows, and does not say that none waits', () => {
			listOf(120);
			const { click, find, text, lastQuery } = render();
			click('next');
			click('next');
			expect(text('range')).toBe('101–120 of 120');
			listOf(70);
			click('refresh');
			expect(find('empty')).toBeNull();
			expect(find('letter-at-50')).not.toBeNull();
			expect(text('range')).toBe('51–70 of 70');
			expect(lastQuery().offset).toBe(50);
		});
	});

	it('says that nothing waits, and why when the API refuses', () => {
		api.deadLetters.mockReturnValue(of({ items: [], total: 0 }));
		const { text, click } = render();
		expect(text('empty')).toBe('No failed job waits for a decision');
		api.deadLetters.mockReturnValue(throwError(() => apiError(403, 'ADMIN_OPERATOR_REQUIRED')));
		click('refresh');
		expect(text('notice')).toBe('Only the operator of this installation can open this page');
	});
});
