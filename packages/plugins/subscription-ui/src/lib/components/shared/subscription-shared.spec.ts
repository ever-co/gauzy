import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NbDialogService } from '@nebular/theme';
import { of, Subject, throwError } from 'rxjs';
import { apiError, openDialog, renderPage } from '../../testing/subscription-fixtures';
import { askBefore, IAnswer, IQuestion } from './subscription-action-dialog.component';
import { SubscriptionPagerComponent } from './subscription-pager.component';
import { SubscriptionPickerComponent } from './subscription-picker.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

@Component({ template: '' })
class BlankPageComponent {}

describe('The question before a change', () => {
	async function ask(question: Partial<IQuestion<unknown>>) {
		const { fixture } = renderPage(BlankPageComponent, { api: {} });
		const [done, refused] = [jest.fn(), jest.fn()];
		const submit = jest.fn((_: IAnswer) => of<unknown>('changed'));
		askBefore(TestBed.inject(NbDialogService), {
			titleKey: 'SUBSCRIPTIONS.ACTIONS.WAIVE.TITLE',
			messageKey: 'SUBSCRIPTIONS.ACTIONS.WAIVE.MESSAGE',
			confirmKey: 'SUBSCRIPTIONS.ACTIONS.WAIVE.BUTTON',
			params: { amount: '€5.00', period: 'December' },
			submit,
			done,
			refused,
			...question
		});
		TestBed.tick();
		await fixture.whenStable();
		return { dialog: openDialog(), done, refused, submit };
	}
	const text = {
		labelKey: 'SUBSCRIPTIONS.DIALOG.REASON',
		maxLength: 255,
		requiredKey: 'SUBSCRIPTIONS.DIALOG.REASON_REQUIRED'
	};

	it('says what will happen, and changes nothing until it is confirmed', async () => {
		const { dialog, submit } = await ask({});
		expect(dialog.text()).toContain('The customer does not have to pay €5.00 for December.');
		dialog.click('cancel');
		expect(submit).not.toHaveBeenCalled();
		expect(dialog.root()).toBeNull();
	});

	it('asks for a reason it needs, and leads to the field', async () => {
		const { dialog, submit } = await ask({ text });
		dialog.click('confirm');
		expect(submit).not.toHaveBeenCalled();
		expect(dialog.find('text-missing')?.textContent).toContain('Enter a reason');
		expect(document.activeElement).toBe(dialog.find('text'));
		dialog.type('text', '  Goodwill ');
		dialog.click('confirm');
		expect(submit).toHaveBeenCalledWith({ text: 'Goodwill', day: '', choice: '' });
	});

	it('takes no day outside of the ones that are possible', async () => {
		const day = { labelKey: 'SUBSCRIPTIONS.ACTIONS.PAY.DAY', value: '2026-12-28', max: '2026-12-28' };
		const { dialog, submit } = await ask({ day });
		dialog.type('day', '2026-12-29');
		dialog.click('confirm');
		expect(submit).not.toHaveBeenCalled();
		expect(dialog.find('day-wrong')?.textContent).toContain('The day cannot be in the future');
	});

	it('sends the change once, however often the button is pressed', async () => {
		const answer = new Subject<unknown>();
		const submit = jest.fn(() => answer);
		const { dialog, done } = await ask({ submit });
		dialog.click('confirm');
		dialog.click('confirm');
		expect(submit).toHaveBeenCalledTimes(1);
		answer.next('changed');
		expect(done).toHaveBeenCalledWith('changed');
		expect(dialog.root()).toBeNull();
	});

	it('stays open when the change is refused, and says why', async () => {
		const { dialog, done, refused } = await ask({
			submit: () => throwError(() => apiError(412, 'ENTITY_VERSION_CONFLICT'))
		});
		dialog.click('confirm');
		expect(dialog.text()).toContain('Somebody changed this in the meantime.');
		expect(done).not.toHaveBeenCalled();
		expect(refused).toHaveBeenCalled();
	});
});

describe('SubscriptionPickerComponent', () => {
	const choices = [
		{ value: 'plan-1', label: 'Coffee club' },
		{ value: 'plan-2', label: 'Pro' }
	];

	function open(value: string | null) {
		jest.useFakeTimers();
		const page = renderPage(SubscriptionPickerComponent, { api: {}, inputs: { choices, value } });
		const picks: (string | null)[] = [];
		page.fixture.componentInstance.valueChange.subscribe((pick) => picks.push(pick));
		const field = page.el.querySelector('input') as HTMLInputElement;
		const type = (text: string) => {
			field.value = text;
			field.dispatchEvent(new Event('input'));
			page.settle();
		};
		const leave = () => {
			field.dispatchEvent(new Event('blur'));
			jest.advanceTimersByTime(500);
			page.settle();
		};
		return { ...page, field, leave, picks, type, matches: () => page.fixture.componentInstance.matches() };
	}
	afterEach(() => jest.useRealTimers());

	it('offers what matches the letters', () => {
		const { matches, type } = open(null);
		expect(matches()).toEqual(choices);
		type('coff');
		expect(matches()).toEqual([choices[0]]);
	});

	it('puts back what was chosen when nothing else is', () => {
		const { field, leave, picks, type } = open('plan-1');
		type('Cof');
		leave();
		expect(field.value).toBe('Coffee club');
		expect(picks).toEqual([]);
	});

	it('still shows what was picked when a search has replaced the choices', () => {
		const { field, fixture, leave, settle, type } = open(null);
		fixture.componentInstance.pick(choices[1]);
		fixture.componentRef.setInput('value', 'plan-2');
		type('Cof');
		fixture.componentRef.setInput('choices', [choices[0]]);
		settle();
		leave();
		expect(field.value).toBe('Pro');
	});

	it('keeps what is typed when the person comes back at once', () => {
		const { field, settle, type } = open('plan-1');
		type('Pr');
		field.dispatchEvent(new Event('blur'));
		type('Pro');
		jest.advanceTimersByTime(500);
		settle();
		expect(field.value).toBe('Pro');
		field.dispatchEvent(new Event('blur'));
		field.dispatchEvent(new Event('focus'));
		jest.advanceTimersByTime(500);
		settle();
		expect(field.value).toBe('Pro');
	});

	it('takes an emptied field as no choice at once, for a button may be pressed right after', () => {
		const { field, fixture, leave, picks, settle, type } = open('plan-1');
		type('');
		expect(picks).toEqual([null]);
		fixture.componentRef.setInput('value', null);
		settle();
		leave();
		expect(picks).toEqual([null]);
		expect(field.value).toBe('');
	});
});

describe('SubscriptionPagerComponent', () => {
	const pager = (inputs: object) =>
		renderPage(SubscriptionPagerComponent, { api: {}, inputs: { limit: 20, ...inputs } });

	it('says which rows are shown, and leads to the others', () => {
		const page = pager({ total: 45, offset: 20 });
		const moves: number[] = [];
		page.fixture.componentInstance.move.subscribe((offset) => moves.push(offset));
		expect(page.el.textContent).toContain('21–40 of 45');
		page.click('next');
		page.click('previous');
		expect(moves).toEqual([40, 0]);
	});

	it('only counts where everything fits on one page', () => {
		const { el, find } = pager({ total: 20, offset: 0 });
		expect(el.textContent).toContain('1–20 of 20');
		expect(find('next')).toBeNull();
	});
});
