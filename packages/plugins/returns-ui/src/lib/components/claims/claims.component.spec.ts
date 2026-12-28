import { of } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { IOrderClaim } from '../../models/returns.model';
import { claim, lookupMock, openDialog, orderBrief, pageOf, renderPage, textOf } from '../../testing/returns-fixtures';
import { ClaimDetailComponent } from './claim-detail.component';
import { ClaimsComponent } from './claims.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

const ALL = [PermissionsEnum.CLAIMS_RESOLVE, PermissionsEnum.CLAIMS_CREATE, PermissionsEnum.REFUNDS_APPROVE];

describe('ClaimsComponent', () => {
	it('shows what is wrong, what is asked for and by whom', () => {
		const claims = jest.fn(() => of(pageOf(claim())));
		const lookup = { ...lookupMock(), orders: () => of(new Map([['order-1', orderBrief()]])) };
		const page = renderPage(ClaimsComponent, { api: { claims }, lookup });
		const cells = Array.from(page.find('claim-claim-1')?.querySelectorAll('th, td') ?? [], textOf);
		expect(cells).toEqual([
			'CLM-0003',
			'Requested',
			'Money back',
			'SO-1042',
			'Ada Lovelace',
			'Damaged',
			'$25.50',
			'Dec 21, 2026'
		]);
	});
});

describe('ClaimDetailComponent', () => {
	function setup(record: Partial<IOrderClaim> = {}, permissions = ALL) {
		const api = {
			claim: jest.fn(() => of(claim(record))),
			approveClaim: jest.fn(() => of({})),
			rejectClaim: jest.fn(() => of({})),
			cancelClaim: jest.fn(() => of({})),
			closeClaim: jest.fn(() => of({}))
		};
		return { api, page: renderPage(ClaimDetailComponent, { api, permissions, id: 'claim-1' }) };
	}

	it.each([
		['REQUESTED', ALL, ['approve', 'reject', 'cancel']],
		['APPROVED', ALL, ['close', 'reject', 'cancel']],
		['CLOSED', ALL, []],
		['REQUESTED', [PermissionsEnum.CLAIMS_RESOLVE], ['reject']],
		['REQUESTED', [PermissionsEnum.CLAIMS_CREATE], ['cancel']],
		['REQUESTED', [], []]
	] as const)('offers a %s claim for money back, with %j, %j', (status, permissions, expected) => {
		expect(setup({ status }, [...permissions]).page.actions()).toEqual(expected);
	});

	it('approves money back with the amount asked for, which can be changed', () => {
		const { page, api } = setup();
		page.click('action-approve');
		const dialog = openDialog();
		expect((dialog.find('amount') as HTMLInputElement).value).toBe('25.5');
		dialog.type('amount', '20');
		dialog.click('confirm');
		page.fixture.detectChanges();
		expect(api.approveClaim).toHaveBeenCalledWith('claim-1', { refundAmount: '20', note: '' });
		expect(page.text('outcome')).toBe('The claim is approved and the refund is recorded.');
	});

	it('approves a replacement without speaking of money', () => {
		const { page, api } = setup({ type: 'REPLACE', refundAmount: null });
		page.click('action-approve');
		const dialog = openDialog();
		expect(dialog.find('amount')).toBeNull();
		dialog.click('confirm');
		expect(api.approveClaim).toHaveBeenCalledWith('claim-1', { note: '' });
	});

	it('rejects only with a reason', () => {
		const { page, api } = setup();
		page.click('action-reject');
		const dialog = openDialog();
		dialog.click('confirm');
		expect(api.rejectClaim).not.toHaveBeenCalled();
		dialog.type('text', 'No proof');
		dialog.click('confirm');
		expect(api.rejectClaim).toHaveBeenCalledWith('claim-1', 'No proof');
	});

	it('says which text on record the entered one takes the place of', () => {
		const { page } = setup({ reason: 'Arrived broken', note: 'Photos in the email' });
		page.click('action-reject');
		expect(textOf(openDialog().find('replaces'))).toBe('This replaces what is on record: Arrived broken');
		openDialog().click('cancel');
		page.click('action-approve');
		expect(textOf(openDialog().find('replaces'))).toBe('This replaces what is on record: Photos in the email');
	});

	it('offers to finish a refund that was never confirmed', () => {
		const { page } = setup({ status: 'APPROVED', metadata: { refundDecisionKey: 'key-1' } });
		expect(page.text('refund-unfinished')).toContain('does not pay twice');
		expect(page.text('action-approve')).toBe('Finish refund');
	});

	it.each(['close', 'reject', 'cancel'])('warns to check that refund before the claim is ended: %s', (action) => {
		const { page } = setup({ status: 'APPROVED', metadata: { refundDecisionKey: 'key-1' } });
		page.click(`action-${action}`);
		expect(textOf(openDialog().find('message'))).toContain('Check whether the money went back');
	});

	it('does not speak of a refund where none was started', () => {
		const { page } = setup({ type: 'REPLACE', status: 'APPROVED' });
		page.click('action-close');
		expect(textOf(openDialog().find('message'))).toBe('The replacement is sent and nothing is left to do.');
	});

	it('tells the goods claimed from the ones sent in their place', () => {
		const { page } = setup({
			type: 'REPLACE',
			lines: [
				...(claim().lines ?? []),
				{ id: 'line-new', variantId: 'variant-9', quantity: '1', reason: 'OTHER', isAdditionalItem: true }
			]
		});
		expect(page.text('line-claim-line-1')).toContain('Damaged');
		expect(page.text('line-line-new')).toContain('Sent as a replacement');
		expect(page.text('line-line-new')).not.toContain('Other');
	});
});
