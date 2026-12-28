import { TestBed } from '@angular/core/testing';
import { NEVER, of, Subject, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { IOrderReturn } from '../../models/returns.model';
import {
	apiError,
	lookupMock,
	noAnswer,
	openDialog,
	orderBrief,
	orderReturn,
	pageOf,
	renderPage,
	returnLine,
	returnReason,
	textOf
} from '../../testing/returns-fixtures';
import { ReturnDetailComponent } from './return-detail.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

const ALL = [
	PermissionsEnum.RETURNS_APPROVE,
	PermissionsEnum.RETURNS_REJECT,
	PermissionsEnum.RETURNS_RECEIVE,
	PermissionsEnum.RETURNS_CREATE,
	PermissionsEnum.REFUNDS_APPROVE
];

describe('ReturnDetailComponent', () => {
	function setup(record: Partial<IOrderReturn> = {}, permissions = ALL, changes: object = {}, lookup: object = {}) {
		const api = {
			return: jest.fn(() => of(orderReturn(record))),
			reasons: jest.fn(() => of(pageOf(returnReason()))),
			approveReturn: jest.fn(() => of({})),
			rejectReturn: jest.fn(() => of({})),
			cancelReturn: jest.fn(() => of({})),
			closeReturn: jest.fn(() => of({})),
			receiveReturn: jest.fn(() => of({})),
			refundReturn: jest.fn(() => of({})),
			shipReturn: jest.fn(() => of({})),
			...changes
		};
		const found = { ...lookupMock(), order: jest.fn(() => of(orderBrief())), ...lookup };
		const page = renderPage(ReturnDetailComponent, { api, permissions, lookup: found, id: 'return-1' });
		return { api, page, lookup: found };
	}

	it('shows the return, its order and its lines', () => {
		const { page } = setup({
			note: 'Left at the door',
			lines: [returnLine({ receivedQuantity: '1.000000', damagedQuantity: '1.000000', reasonId: 'reason-1' })]
		});
		expect(page.text('order')).toBe('SO-1042');
		expect(page.text('customer')).toBe('Ada Lovelace');
		expect(page.text('reasons')).toBe('Too small');
		expect(page.text('location')).toBe('Main warehouse');
		expect(page.text('note')).toBe('Left at the door');
		const cells = Array.from(page.find('line-line-1')?.querySelectorAll('th, td') ?? [], textOf);
		expect(cells).toEqual(['Wool socks SOCK-42', 'Too small', '3', '1', '1', '1']);
	});

	it('does without the order for a person who may not see it', () => {
		const { page } = setup({}, ALL, {}, { order: jest.fn(() => of(null)) });
		expect(page.text('order')).toBe('–');
		expect(page.text('line-line-1')).toContain('Item 1');
	});

	it.each([
		['REQUESTED', ALL, ['approve', 'reject', 'cancel']],
		['APPROVED', ALL, ['receive', 'shipping', 'reject', 'cancel']],
		['PARTIALLY_RECEIVED', ALL, ['receive', 'refund', 'close']],
		['CLOSED', ALL, ['refund']],
		['REJECTED', ALL, []],
		['REQUESTED', [PermissionsEnum.RETURNS_APPROVE], ['approve']],
		['REQUESTED', [PermissionsEnum.RETURNS_REJECT], ['reject']],
		['APPROVED', [PermissionsEnum.RETURNS_RECEIVE], ['receive']],
		['APPROVED', [], []]
	] as const)('offers a %s return, with %j, %j', (status, permissions, expected) => {
		const { page } = setup({ status }, [...permissions]);
		expect(page.actions()).toEqual(expected);
	});

	it('approves the version on screen, and shows the return as it became', () => {
		const { page, api } = setup({ status: 'REQUESTED' });
		api.return.mockReturnValue(of(orderReturn({ status: 'APPROVED', version: 5 })));
		page.click('action-approve');
		const dialog = openDialog();
		expect(dialog.text()).toContain('Approve RET-0012');
		dialog.type('text', ' As agreed ');
		dialog.click('confirm');
		page.fixture.detectChanges();
		expect(api.approveReturn).toHaveBeenCalledWith(expect.objectContaining({ version: 4 }), 'As agreed');
		expect(dialog.root()).toBeNull();
		expect(page.text('outcome')).toBe('The return is approved.');
		expect(page.actions()).toEqual(['receive', 'shipping', 'reject', 'cancel']);
	});

	it('says which text on record the entered one takes the place of', () => {
		const { page } = setup({ status: 'REQUESTED', note: 'Call before noon', reason: 'Too small for me' });
		const replaced = (action: string) => {
			page.click(`action-${action}`);
			const dialog = openDialog();
			const text = textOf(dialog.find('replaces'));
			dialog.click('cancel');
			return text;
		};
		expect(replaced('approve')).toBe('This replaces what is on record: Call before noon');
		expect(replaced('reject')).toBe('This replaces what is on record: Too small for me');
		expect(replaced('cancel')).toBe('This replaces what is on record: Too small for me');
	});

	it('speaks of no other text where there is none on record', () => {
		const { page } = setup({ status: 'REQUESTED' });
		page.click('action-approve');
		expect(openDialog().find('replaces')).toBeNull();
	});

	it('rejects only with a reason', () => {
		const { page, api } = setup({ status: 'REQUESTED' });
		page.click('action-reject');
		const dialog = openDialog();
		expect(dialog.find('text-missing')).toBeNull();
		dialog.type('text', '   ');
		dialog.click('confirm');
		expect(textOf(dialog.find('text-missing'))).toBe('Enter a reason');
		expect(document.activeElement).toBe(dialog.find('text'));
		expect(api.rejectReturn).not.toHaveBeenCalled();
		dialog.type('text', 'Worn');
		dialog.click('confirm');
		expect(api.rejectReturn).toHaveBeenCalledWith(expect.objectContaining({ id: 'return-1' }), 'Worn');
	});

	it('cancels without one, from a button that does not read as leaving the dialog', () => {
		const { page, api } = setup();
		page.click('action-cancel');
		const dialog = openDialog();
		expect(textOf(dialog.find('cancel'))).toBe('Go back');
		expect(textOf(dialog.find('confirm'))).toBe('Yes, cancel it');
		dialog.click('confirm');
		expect(api.cancelReturn).toHaveBeenCalledWith(expect.objectContaining({ id: 'return-1' }), '');
	});

	it('says what is given up on when a return is closed before everything came back', () => {
		const { page, api } = setup({
			status: 'PARTIALLY_RECEIVED',
			lines: [returnLine({ receivedQuantity: '1.000000' })]
		});
		page.click('action-close');
		const dialog = openDialog();
		expect(dialog.text()).toContain('Not everything came back (missing: 2).');
		dialog.click('confirm');
		expect(api.closeReturn).toHaveBeenCalledTimes(1);
	});

	it('says so with the goods that came back while the question was open', () => {
		const conflict = throwError(() => apiError(409, 'ENTITY_VERSION_CONFLICT'));
		const lines = [returnLine({ receivedQuantity: '1.000000' })];
		const { page, api } = setup({ status: 'PARTIALLY_RECEIVED', lines }, ALL, {
			closeReturn: jest.fn(() => conflict)
		});
		page.click('action-close');
		const dialog = openDialog();
		api.return.mockReturnValue(
			of(orderReturn({ status: 'RECEIVED', version: 5, lines: [returnLine({ receivedQuantity: '3.000000' })] }))
		);
		dialog.click('confirm');
		expect(textOf(dialog.find('message'))).toBe('Everything came back. A refund is still possible after closing.');
	});

	describe('receiving', () => {
		const lines = [returnLine(), returnLine({ id: 'line-2', orderLineId: 'other', quantity: '2.000000' })];

		it('sends a quantity for each line and what becomes of the goods', () => {
			const { page, api } = setup({ lines });
			page.click('action-receive');
			const dialog = openDialog('receive-dialog');
			dialog.type('quantity', '2', 'receive-line-1');
			dialog.choose('goods', 'Write off', 'receive-line-1');
			dialog.choose('goods', 'Damaged', 'receive-line-2');
			dialog.type('note', 'Box was open');
			dialog.click('confirm');
			page.fixture.detectChanges();
			expect(api.receiveReturn).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'return-1', version: 4 }),
				{
					lines: [
						{ lineId: 'line-1', receivedQuantity: 2, damagedQuantity: 0, restock: false },
						{ lineId: 'line-2', receivedQuantity: 0, damagedQuantity: 2 }
					],
					warehouseId: 'warehouse-1',
					note: 'Box was open'
				},
				expect.any(String)
			);
			expect(page.text('outcome')).toBe('The goods are received.');
		});

		it('returns everything still expected to stock when nothing is changed', () => {
			const { page, api } = setup({ lines: [returnLine({ receivedQuantity: '1.000000' })] });
			page.click('action-receive');
			openDialog('receive-dialog').click('confirm');
			expect(api.receiveReturn).toHaveBeenCalledWith(
				expect.anything(),
				{
					lines: [{ lineId: 'line-1', receivedQuantity: 2, damagedQuantity: 0, restock: true }],
					warehouseId: 'warehouse-1'
				},
				expect.any(String)
			);
		});

		it('sends nothing while a quantity is wrong, or when nothing arrived', () => {
			const { page, api } = setup();
			page.click('action-receive');
			const dialog = openDialog('receive-dialog');
			dialog.type('quantity', '4', 'receive-line-1');
			expect(textOf(dialog.find('line-problem'))).toBe('At most 3 can be received');
			dialog.click('confirm');
			dialog.type('quantity', 'two', 'receive-line-1');
			expect(textOf(dialog.find('line-problem'))).toBe('Enter a quantity, such as 2');
			dialog.click('confirm');
			dialog.type('quantity', '0', 'receive-line-1');
			dialog.click('confirm');
			expect(textOf(dialog.find('nothing-arrived'))).toBe('Enter at least one item that arrived');
			expect(api.receiveReturn).not.toHaveBeenCalled();
		});

		it('says where the goods of a line go that names a place of its own', () => {
			const places = [
				{ id: 'warehouse-1', name: 'Main warehouse' },
				{ id: 'warehouse-2', name: 'Repair shop' }
			];
			const own = [
				returnLine({ warehouseId: 'warehouse-1' }),
				returnLine({ id: 'line-2', warehouseId: 'warehouse-2' }),
				returnLine({ id: 'line-3', warehouseId: 'warehouse-3' })
			];
			const { page } = setup({ lines: own }, ALL, {}, { warehouses: () => of(places) });
			page.click('action-receive');
			const dialog = openDialog('receive-dialog');
			const place = (line: string) => textOf(dialog.find('own-place', `receive-${line}`));
			expect(place('line-1')).toBe('');
			expect(place('line-2')).toBe('Goes to its own location: Repair shop');
			expect(place('line-3')).toBe('Goes to a location of its own');
			dialog.choose('warehouse', 'Repair shop');
			expect(place('line-1')).toBe('Goes to its own location: Main warehouse');
			expect(place('line-2')).toBe('');
		});

		it('says which note on the return the entered one takes the place of', () => {
			const { page } = setup({ note: 'Call before noon' });
			page.click('action-receive');
			expect(textOf(openDialog('receive-dialog').find('replaces'))).toBe(
				'This replaces what is on record: Call before noon'
			);
		});

		it('does not say that everything came back when the return can no longer be read', () => {
			const { page, api } = setup({}, ALL, { receiveReturn: jest.fn(() => throwError(() => apiError(403))) });
			page.click('action-receive');
			const dialog = openDialog('receive-dialog');
			api.return.mockReturnValue(throwError(() => apiError(403)) as never);
			dialog.click('confirm');
			expect(dialog.find('all-received')).toBeNull();
			expect(textOf(dialog.find('problem'))).toContain('The change was not made.');
		});

		it('asks where the goods arrived when the return does not say', () => {
			const { page, api } = setup({ warehouseId: null, warehouse: null });
			page.click('action-receive');
			const dialog = openDialog('receive-dialog');
			dialog.click('confirm');
			expect(textOf(dialog.find('place-missing'))).toBe('Choose where the goods arrived');
			expect(api.receiveReturn).not.toHaveBeenCalled();
			dialog.choose('warehouse', 'Main warehouse');
			dialog.click('confirm');
			expect(api.receiveReturn).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ warehouseId: 'warehouse-1' }),
				expect.any(String)
			);
		});

		it('says so when there is no place to choose, and not while the places are read', () => {
			const none = setup({ warehouseId: null, warehouse: null }, ALL, {}, { warehouses: () => of([]) });
			none.page.click('action-receive');
			expect(textOf(openDialog('receive-dialog').find('place-missing'))).toContain('names no location');
		});

		it('keeps quiet about the place while the places are read', () => {
			const reading = setup({ warehouseId: null, warehouse: null }, ALL, {}, { warehouses: () => NEVER });
			reading.page.click('action-receive');
			expect(openDialog('receive-dialog').find('place-missing')).toBeNull();
		});

		it('follows the return when somebody else received a part of it', () => {
			const conflict = throwError(() => apiError(409, 'ENTITY_VERSION_CONFLICT'));
			const { page, api } = setup({}, ALL, { receiveReturn: jest.fn(() => conflict) });
			page.click('action-receive');
			const dialog = openDialog('receive-dialog');
			api.return.mockReturnValue(
				of(orderReturn({ version: 5, lines: [returnLine({ receivedQuantity: '2.000000' })] }))
			);
			dialog.click('confirm');
			page.fixture.detectChanges();
			expect(textOf(dialog.find('problem'))).toContain('Somebody changed this return in the meantime.');
			expect(dialog.text()).toContain('Still expected: 1');
			expect(textOf(dialog.find('line-problem'))).toBe('At most 1 can be received');
			dialog.type('quantity', '1', 'receive-line-1');
			dialog.click('confirm');
			expect(api.receiveReturn).toHaveBeenLastCalledWith(
				expect.objectContaining({ version: 5 }),
				expect.objectContaining({ lines: [expect.objectContaining({ receivedQuantity: 1 })] }),
				expect.any(String)
			);
		});

		it('sends exactly the same receipt again when no answer came, whatever arrived by then', () => {
			const receiveReturn = jest.fn<unknown, [object, object, string]>(() => throwError(noAnswer));
			const { page, api } = setup({ lines }, ALL, { receiveReturn });
			page.click('action-receive');
			const dialog = openDialog('receive-dialog');
			dialog.type('quantity', '1', 'receive-line-2');
			// The receipt was made: one line is complete, and of the other a part is still expected.
			const received = [
				returnLine({ receivedQuantity: '3.000000' }),
				{ ...lines[1], receivedQuantity: '1.000000' }
			];
			api.return.mockReturnValue(of(orderReturn({ version: 5, lines: received })));
			dialog.click('confirm');
			expect(textOf(dialog.find('hint'))).toContain('it sends the same request');
			expect((dialog.find('quantity', 'receive-line-2') as HTMLInputElement).readOnly).toBe(true);
			dialog.type('quantity', '2', 'receive-line-2');
			dialog.click('confirm');
			const [first, second] = receiveReturn.mock.calls;
			expect(first[2]).toMatch(/^[0-9a-f-]{32,36}$/);
			expect(second).toEqual(first);
		});

		it('shows the receipt that was sent, not one changed while it was on its way', () => {
			const answer = new Subject<never>();
			const receiveReturn = jest.fn<unknown, [object, object, string]>(() => answer);
			const { page } = setup({ lines }, ALL, { receiveReturn });
			page.click('action-receive');
			const dialog = openDialog('receive-dialog');
			dialog.type('quantity', '1', 'receive-line-2');
			dialog.click('confirm');
			dialog.tryToType('quantity', '2', 'receive-line-2');
			dialog.tryToType('note', 'Box was open');
			expect(dialog.isOpen('goods', 'receive-line-2')).toBe(false);
			expect(dialog.isOpen('warehouse')).toBe(false);
			answer.error(noAnswer());
			TestBed.tick();
			expect(dialog.value('quantity', 'receive-line-2')).toBe('1');
			expect(dialog.value('note')).toBe('');
			dialog.click('confirm');
			const [first, second] = receiveReturn.mock.calls;
			expect(second).toEqual(first);
		});

		it('lets the receipt be changed again once it is refused', () => {
			const answer = new Subject<never>();
			const { page } = setup({}, ALL, { receiveReturn: jest.fn(() => answer) });
			page.click('action-receive');
			const dialog = openDialog('receive-dialog');
			const isOpen = () => [
				dialog.isOpen('quantity', 'receive-line-1'),
				dialog.isOpen('goods', 'receive-line-1'),
				dialog.isOpen('warehouse'),
				dialog.isOpen('note')
			];
			expect(isOpen()).toEqual([true, true, true, true]);
			dialog.click('confirm');
			expect(isOpen()).toEqual([false, false, false, false]);
			answer.error(apiError(400));
			TestBed.tick();
			expect(isOpen()).toEqual([true, true, true, true]);
		});

		it('shows what became of the return once the person goes back without an answer', () => {
			const { page, api } = setup({}, ALL, { receiveReturn: jest.fn(() => throwError(noAnswer)) });
			page.click('action-receive');
			const dialog = openDialog('receive-dialog');
			dialog.click('confirm');
			expect(api.return).toHaveBeenCalledTimes(1);
			api.return.mockReturnValue(of(orderReturn({ status: 'RECEIVED', version: 5 })));
			dialog.click('cancel');
			page.fixture.detectChanges();
			expect(page.actions()).toEqual(['refund', 'close']);
		});
	});

	describe('refunding', () => {
		const received = { status: 'RECEIVED' as const, refundAmount: '10.000000' };

		it('asks for the amount and gives it back', () => {
			const { page, api } = setup(received);
			page.click('action-refund');
			const dialog = openDialog();
			expect(dialog.text()).toContain('now $10.00');
			dialog.click('confirm');
			expect(textOf(dialog.find('amount-missing'))).toContain('Enter an amount above zero');
			dialog.type('amount', '1,000');
			dialog.click('confirm');
			expect(api.refundReturn).not.toHaveBeenCalled();
			dialog.type('amount', '12,5');
			expect(textOf(dialog.find('amount-in-words'))).toBe('$12.50');
			dialog.click('confirm');
			expect(api.refundReturn).toHaveBeenCalledWith(
				expect.objectContaining({ version: 4 }),
				{ amount: '12.5' },
				expect.any(String)
			);
		});

		it('sends a refused refund again under a new key, as it was changed', () => {
			const refundReturn = jest.fn<unknown, [object, object, string]>(() =>
				throwError(() => apiError(400, undefined, 'Too much.'))
			);
			const { page } = setup(received, ALL, { refundReturn });
			page.click('action-refund');
			const dialog = openDialog();
			dialog.type('amount', '5');
			dialog.click('confirm');
			expect(textOf(dialog.find('problem'))).toBe('The change was not made. Too much.');
			dialog.type('amount', '4');
			dialog.click('confirm');
			const [first, second] = refundReturn.mock.calls;
			expect(second[1]).toEqual({ amount: '4' });
			expect(second[2]).not.toBe(first[2]);
		});

		it('does not send another refund when only the note was changed after a lost answer', () => {
			const refundReturn = jest.fn<unknown, [object, object, string]>(() => throwError(noAnswer));
			const { page } = setup(received, ALL, { refundReturn });
			page.click('action-refund');
			const dialog = openDialog();
			dialog.type('amount', '5');
			dialog.click('confirm');
			expect(textOf(dialog.find('problem'))).toContain('may or may not have been made');
			expect((dialog.find('text') as HTMLTextAreaElement).readOnly).toBe(true);
			dialog.type('text', 'Agreed by phone');
			dialog.type('amount', '6');
			dialog.click('confirm');
			const [first, second] = refundReturn.mock.calls;
			expect(second).toEqual(first);
		});

		it('shows the amount that was sent, not one typed while the refund was on its way', () => {
			const answer = new Subject<never>();
			const refundReturn = jest.fn<unknown, [object, object, string]>(() => answer);
			const { page } = setup(received, ALL, { refundReturn });
			page.click('action-refund');
			const dialog = openDialog();
			dialog.type('amount', '10');
			dialog.click('confirm');
			dialog.tryToType('amount', '20');
			dialog.tryToType('text', 'Agreed by phone');
			answer.error(noAnswer());
			TestBed.tick();
			expect(dialog.value('amount')).toBe('10');
			expect(textOf(dialog.find('amount-in-words'))).toBe('$10.00');
			expect(dialog.value('text')).toBe('');
			dialog.click('confirm');
			const [first, second] = refundReturn.mock.calls;
			expect(first[1]).toEqual({ amount: '10' });
			expect(second).toEqual(first);
		});

		it('lets the amount be changed again once the refund is refused, and keeps the cursor in it', () => {
			const answer = new Subject<never>();
			const refundReturn = jest.fn<unknown, [object, object, string]>(() => answer);
			const { page } = setup(received, ALL, { refundReturn });
			page.click('action-refund');
			const dialog = openDialog();
			dialog.type('amount', '10');
			dialog.find('amount')?.focus();
			dialog.click('confirm');
			expect([dialog.isOpen('amount'), dialog.isOpen('text')]).toEqual([false, false]);
			expect(document.activeElement).toBe(dialog.find('amount'));
			answer.error(apiError(400, undefined, 'Too much.'));
			TestBed.tick();
			expect([dialog.isOpen('amount'), dialog.isOpen('text')]).toEqual([true, true]);
			expect(document.activeElement).toBe(dialog.find('amount'));
			dialog.tryToType('amount', '4');
			dialog.click('confirm');
			expect(refundReturn.mock.calls[1][1]).toEqual({ amount: '4' });
		});

		it('repeats it while the first one is still being made, and nothing once that is refused', () => {
			const refundReturn = jest.fn<unknown, [object, object, string]>(() => throwError(noAnswer));
			const { page } = setup(received, ALL, { refundReturn });
			page.click('action-refund');
			const dialog = openDialog();
			dialog.type('amount', '5');
			dialog.click('confirm');
			refundReturn.mockReturnValue(throwError(() => apiError(409, 'IDEMPOTENCY_IN_PROGRESS')));
			dialog.click('confirm');
			// The return changed, and perhaps because the first refund was given.
			refundReturn.mockReturnValue(throwError(() => apiError(409, 'ENTITY_VERSION_CONFLICT')));
			dialog.click('confirm');
			expect(textOf(dialog.find('hint'))).toBe('Nothing more is sent from here. Go back to start again.');
			dialog.click('confirm');
			expect(new Set(refundReturn.mock.calls.map(([, , key]) => key)).size).toBe(1);
			expect(refundReturn).toHaveBeenCalledTimes(3);
		});

		it('does not call a refund undone when the API failed on the way, nor pays it a second time', () => {
			const refundReturn = jest.fn<unknown, [object, object, string]>(() => throwError(() => apiError(500)));
			const { page, api } = setup(received, ALL, { refundReturn });
			page.click('action-refund');
			const dialog = openDialog();
			dialog.type('amount', '5');
			// The money went back before the API failed.
			api.return.mockReturnValue(of(orderReturn({ ...received, refundAmount: '15.000000', version: 5 })));
			dialog.click('confirm');
			expect(textOf(dialog.find('problem'))).toContain('may or may not have been made');
			expect(textOf(dialog.find('message'))).toContain('now $15.00');
			dialog.click('confirm');
			expect(refundReturn).toHaveBeenCalledTimes(1);
		});

		it('reads the return again when the answer is lost after the person went back', () => {
			const answer = new Subject<never>();
			const { page, api } = setup(received, ALL, { refundReturn: jest.fn(() => answer) });
			page.click('action-refund');
			const dialog = openDialog();
			dialog.type('amount', '5');
			dialog.click('confirm');
			dialog.click('cancel');
			expect(api.return).toHaveBeenCalledTimes(1);
			answer.error(noAnswer());
			expect(api.return).toHaveBeenCalledTimes(2);
		});

		it('names the refund on the return as it is now, when somebody else gave one meanwhile', () => {
			const conflict = throwError(() => apiError(409, 'ENTITY_VERSION_CONFLICT'));
			const { page, api } = setup(received, ALL, { refundReturn: jest.fn(() => conflict) });
			page.click('action-refund');
			const dialog = openDialog();
			expect(textOf(dialog.find('message'))).toContain('now $10.00');
			dialog.type('amount', '5');
			api.return.mockReturnValue(of(orderReturn({ ...received, refundAmount: '15.000000', version: 5 })));
			dialog.click('confirm');
			expect(textOf(dialog.find('message'))).toContain('now $15.00');
		});
	});

	it('creates the shipment back and hands over its label', () => {
		const made = { fulfillmentId: 'f-1', trackingNumber: '1Z999', labelUrl: 'https://labels.example.com/1.pdf' };
		const { page, api } = setup({}, ALL, { shipReturn: jest.fn(() => of(made)) });
		page.click('action-shipping');
		const dialog = openDialog('shipping-dialog');
		dialog.choose('shipping-option', 'Parcel service');
		dialog.click('confirm');
		page.fixture.detectChanges();
		expect(api.shipReturn).toHaveBeenCalledWith(expect.objectContaining({ version: 4 }), {
			shippingOptionId: 'option-1',
			warehouseId: 'warehouse-1',
			trackingNumber: ''
		});
		expect(page.text('outcome')).toContain('Tracking number: 1Z999.');
		expect(page.find('label')?.getAttribute('href')).toBe(made.labelUrl);
	});

	it('does not create a second shipment when nobody knows whether the first one was made', () => {
		const shipReturn = jest.fn<unknown, [object, object]>(() => throwError(noAnswer));
		const { page, api } = setup({}, ALL, { shipReturn });
		page.click('action-shipping');
		const dialog = openDialog('shipping-dialog');
		// The shipment was made, which changed the return.
		api.return.mockReturnValue(of(orderReturn({ version: 5 })));
		dialog.click('confirm');
		expect(textOf(dialog.find('problem'))).toContain('may or may not have been made');
		expect(textOf(dialog.find('hint'))).toBe('Nothing more is sent from here. Go back to start again.');
		expect(dialog.find('confirm')?.getAttribute('aria-disabled')).toBe('true');
		dialog.click('confirm');
		expect(shipReturn).toHaveBeenCalledTimes(1);
	});

	it('takes no change of a shipment that is on its way, and takes one again once it is refused', () => {
		const answer = new Subject<never>();
		const { page } = setup({}, ALL, { shipReturn: jest.fn(() => answer) });
		page.click('action-shipping');
		const dialog = openDialog('shipping-dialog');
		const isOpen = () => ['shipping-option', 'warehouse', 'tracking'].map((field) => dialog.isOpen(field));
		expect(isOpen()).toEqual([true, true, true]);
		dialog.click('confirm');
		expect(isOpen()).toEqual([false, false, false]);
		answer.error(apiError(404));
		TestBed.tick();
		expect(isOpen()).toEqual([true, true, true]);
	});

	it('creates the shipment once a refusal is dealt with', () => {
		const shipReturn = jest.fn<unknown, [object, object]>(() => throwError(() => apiError(404)));
		const { page } = setup({}, ALL, { shipReturn });
		page.click('action-shipping');
		const dialog = openDialog('shipping-dialog');
		dialog.click('confirm');
		expect(dialog.find('hint')).toBeNull();
		shipReturn.mockReturnValue(of({ fulfillmentId: 'f-1' }));
		dialog.click('confirm');
		page.fixture.detectChanges();
		expect(page.text('outcome')).toBe('The return shipment is created.');
	});

	it('offers no link for a label that is not on the web', () => {
		const shipReturn = jest.fn(() => of({ fulfillmentId: 'f-1', labelUrl: 'javascript:alert(1)' }));
		const { page } = setup({}, ALL, { shipReturn });
		page.click('action-shipping');
		openDialog('shipping-dialog').click('confirm');
		page.fixture.detectChanges();
		expect(page.text('outcome')).toBe('The return shipment is created.');
		expect(page.find('label')).toBeNull();
	});

	it('says so when the return is not there', () => {
		const missing = throwError(() => apiError(404, undefined, 'The return was not found.'));
		const { page } = setup({}, ALL, { return: jest.fn(() => missing) });
		expect(page.text('notice')).toBe('This record does not exist in the selected organization.');
		expect(page.actions()).toEqual([]);
	});
});
