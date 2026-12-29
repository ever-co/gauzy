import { of, Subject, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { apiError, openDialog, pageOf, renderPage, returnReason, textOf } from '../../testing/returns-fixtures';
import { ReturnReasonsComponent } from './return-reasons.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

const REASONS = [
	returnReason({ id: 'narrow', code: 'NARROW', label: 'Too narrow', parentId: 'small' }),
	returnReason({ id: 'late', code: 'LATE', label: 'Came too late', isActive: false }),
	returnReason({ id: 'small', code: 'SMALL', label: 'Too small', description: 'In any direction' })
];

describe('ReturnReasonsComponent', () => {
	function setup(permissions = [PermissionsEnum.RETURNS_CREATE], changes: object = {}) {
		const api = {
			reasons: jest.fn(() => of(pageOf(...REASONS))),
			createReason: jest.fn(() => of({})),
			updateReason: jest.fn(() => of({})),
			activateReason: jest.fn(() => of({})),
			deactivateReason: jest.fn(() => of({})),
			...changes
		};
		const page = renderPage(ReturnReasonsComponent, { api, permissions });
		const row = (id: string, test: string) =>
			page.find(`reason-${id}`)?.querySelector<HTMLElement>(`[data-test="${test}"]`) ?? null;
		const press = (id: string, test: string) => {
			row(id, test)?.click();
			page.fixture.detectChanges();
		};
		return { api, page, row, press };
	}

	it('lists each reason with the ones under it, and whether it is active', () => {
		const { page, row } = setup();
		const names = Array.from(page.el.querySelectorAll('tbody .name'), textOf);
		expect(names).toEqual(['Came too late', 'Too small', 'Too narrow']);
		expect(textOf(row('late', 'state'))).toBe('Inactive');
		expect(textOf(row('small', 'state'))).toBe('Active');
	});

	it('only lists them for a person who may not change them', () => {
		const { page, row } = setup([]);
		expect(page.find('add')).toBeNull();
		expect(row('small', 'edit')).toBeNull();
		expect(row('small', 'toggle')).toBeNull();
	});

	it('activates a reason, and reads the list again', () => {
		const { page, api, press, row } = setup();
		expect(textOf(row('late', 'toggle'))).toBe('Activate');
		expect(row('late', 'toggle')?.getAttribute('aria-label')).toBe('Activate Came too late');
		press('late', 'toggle');
		expect(api.activateReason).toHaveBeenCalledWith('late');
		expect(api.deactivateReason).not.toHaveBeenCalled();
		expect(api.reasons).toHaveBeenCalledTimes(2);
		expect(page.text('outcome')).toBe('Came too late: now active.');
	});

	it('deactivates one', () => {
		const { page, api, press } = setup();
		press('small', 'toggle');
		expect(api.deactivateReason).toHaveBeenCalledWith('small');
		expect(page.text('outcome')).toBe('Too small: now inactive.');
	});

	it('switches one at a time, and says why one could not be', () => {
		const answer = new Subject<object>();
		const { page, api, press } = setup(undefined, { activateReason: jest.fn(() => answer) });
		press('late', 'toggle');
		press('small', 'toggle');
		expect(api.deactivateReason).not.toHaveBeenCalled();
		answer.error(apiError(400, undefined, 'It is locked.'));
		page.fixture.detectChanges();
		expect(page.text('problem')).toBe('The change was not made. It is locked.');
		press('small', 'toggle');
		expect(api.deactivateReason).toHaveBeenCalledTimes(1);
	});

	it('adds a reason under another one', () => {
		const { page, api } = setup();
		page.click('add');
		const dialog = openDialog('reason-dialog');
		dialog.click('confirm');
		expect(textOf(dialog.find('label-missing'))).toBe('Enter a name');
		dialog.type('label', ' Too wide ');
		dialog.click('confirm');
		expect(api.createReason).not.toHaveBeenCalled();
		dialog.type('code', 'WIDE');
		dialog.choose('parent', 'Too small');
		dialog.click('confirm');
		page.fixture.detectChanges();
		expect(api.createReason).toHaveBeenCalledWith({
			code: 'WIDE',
			label: 'Too wide',
			description: '',
			parentId: 'small'
		});
		expect(page.text('outcome')).toBe('Too wide: added.');
	});

	it('changes the words of a reason and never its code', () => {
		const { api, press } = setup();
		press('small', 'edit');
		const dialog = openDialog('reason-dialog');
		expect(dialog.find('code')).toBeNull();
		expect(textOf(dialog.find('fixed-code'))).toBe('SMALL');
		dialog.type('label', 'Runs small');
		dialog.click('confirm');
		expect(api.updateReason).toHaveBeenCalledWith('small', {
			label: 'Runs small',
			description: 'In any direction'
		});
	});

	it('keeps what was typed when the API refuses it', () => {
		const taken = throwError(() =>
			apiError(400, undefined, 'A return reason with the code "WIDE" already exists.')
		);
		const { page } = setup(undefined, { createReason: jest.fn(() => taken) });
		page.click('add');
		const dialog = openDialog('reason-dialog');
		dialog.type('label', 'Too wide');
		dialog.type('code', 'WIDE');
		dialog.click('confirm');
		expect(textOf(dialog.find('problem'))).toContain('already exists');
		expect((dialog.find('label') as HTMLInputElement).value).toBe('Too wide');
	});
});
