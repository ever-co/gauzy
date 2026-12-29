import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NbDialogRef } from '@nebular/theme';
import { of, throwError } from 'rxjs';
import { NO_ANSWER, orderLine, purchaseOrder, refusal } from '../../testing/fixtures';
import { queries } from '../../testing/page';
import { PurchasingApiService } from '../services/purchasing-api.service';
import { ReceiveDialogComponent } from './receive-dialog.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

describe('ReceiveDialogComponent', () => {
	function open(
		lines = [
			orderLine('a'),
			orderLine('b', { quantity: '7.500000', receivedQuantity: '2.250000', damagedQuantity: '1.000000' })
		]
	) {
		const ref = { close: jest.fn() };
		const api = { receiveOrder: jest.fn((): unknown => of({})) as jest.Mock };
		TestBed.configureTestingModule({
			imports: [ReceiveDialogComponent],
			providers: [
				{ provide: NbDialogRef, useValue: ref },
				{ provide: PurchasingApiService, useValue: api }
			]
		});
		const fixture = TestBed.createComponent(ReceiveDialogComponent);
		fixture.componentInstance.context = {
			order: purchaseOrder({ status: 'SENT', version: 5, lines }),
			names: signal(new Map([['variant-a', 'Paper A4']])),
			scope: { organizationId: 'org-1', tenantId: 'tenant-1' }
		};
		fixture.detectChanges();
		return { fixture, ref, api, ...queries(fixture) };
	}

	it('starts with what every line still waits for, and sends it as exact decimal strings', () => {
		const { api, click, ref, text } = open();
		expect(text('receive-a')).toContain('Paper A4');
		click('receive-save');
		expect(api.receiveOrder).toHaveBeenCalledWith(
			'order-1',
			5,
			{
				organizationId: 'org-1',
				tenantId: 'tenant-1',
				lines: [
					{ purchaseOrderLineId: 'a', quantity: '10' },
					{ purchaseOrderLineId: 'b', quantity: '4.25' }
				]
			},
			expect.any(String)
		);
		expect(ref.close).toHaveBeenCalledWith('done');
	});

	it('starts in the quantity of the first line', () => {
		const { find } = open();
		TestBed.tick();
		expect(document.activeElement).toBe(find('quantity-a'));
	});

	it('sends the typed quantities without rounding them, and the batch and expiry of the line', () => {
		const { api, type, click } = open();
		type('quantity-a', '0,100001');
		type('damaged-a', '0.2');
		type('batch-a', ' B-7 ');
		type('expires-a', '2027-06-30');
		type('receive-note', 'One box was wet');
		type('quantity-b', '0');
		click('receive-save');
		expect(api.receiveOrder.mock.calls[0][2]).toEqual({
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			note: 'One box was wet',
			lines: [
				{
					purchaseOrderLineId: 'a',
					quantity: '0.100001',
					damagedQuantity: '0.2',
					batchNumber: 'B-7',
					expiresAt: '2027-06-30'
				}
			]
		});
	});

	it('records a line of which everything was broken', () => {
		const { api, type, click } = open([orderLine('a')]);
		type('quantity-a', '');
		type('damaged-a', '10');
		click('receive-save');
		expect(api.receiveOrder.mock.calls[0][2].lines).toEqual([
			{ purchaseOrderLineId: 'a', quantity: '0', damagedQuantity: '10' }
		]);
	});

	it.each(['-1', 'ten', '1.1234567', '1,200'])('does not send the quantity %s', (quantity) => {
		const { api, type, click, find } = open();
		type('quantity-a', quantity);
		click('receive-save');
		expect(api.receiveOrder).not.toHaveBeenCalled();
		expect(find('wrong-quantity')).not.toBeNull();
		expect(find('quantity-a')?.getAttribute('aria-invalid')).toBe('true');
	});

	it('does not record a receipt of nothing', () => {
		const { api, type, click, find } = open([orderLine('a')]);
		type('quantity-a', '0');
		click('receive-save');
		expect(api.receiveOrder).not.toHaveBeenCalled();
		expect(find('nothing-received')).not.toBeNull();
	});

	it('shows a refusal, keeps the count, and asks anew: the API repeats a refusal under its key', () => {
		const { api, type, click, text, ref } = open([orderLine('a')]);
		api.receiveOrder.mockReturnValue(
			throwError(() => refusal(409, 'RECEIPT_OVER_TOLERANCE: 12 is more than ordered'))
		);
		type('quantity-a', '12');
		click('receive-save');
		expect(text('error')).toBe('PURCHASING.ERRORS.RECEIPT_OVER_TOLERANCE 12 is more than ordered');
		expect(ref.close).not.toHaveBeenCalled();

		click('receive-save');
		expect(api.receiveOrder).toHaveBeenCalledTimes(2);
		const keys = api.receiveOrder.mock.calls.map((call) => call[3]);
		expect(keys[1]).not.toBe(keys[0]);

		click('receive-dismiss');
		expect(ref.close).toHaveBeenCalledWith('refused');
	});

	it('sends a delivery no answer came back for again under its key, so it is not counted in twice', () => {
		const { api, type, click } = open([orderLine('a')]);
		api.receiveOrder.mockReturnValue(throwError(() => NO_ANSWER));
		click('receive-save');
		click('receive-save');
		type('quantity-a', '9');
		click('receive-save');
		expect(api.receiveOrder).toHaveBeenCalledTimes(3);
		const keys = api.receiveOrder.mock.calls.map((call) => call[3]);
		expect(keys[1]).toBe(keys[0]);
		expect(keys[2]).not.toBe(keys[0]);
	});
});
