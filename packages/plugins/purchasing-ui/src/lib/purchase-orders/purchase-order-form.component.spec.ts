import { of, Subject, throwError } from 'rxjs';
import { NO_ANSWER, orderLine, purchaseOrder, refusal } from '../../testing/fixtures';
import { catalogOf, renderPage } from '../../testing/page';
import { inZone, WEST } from '../../testing/zone';
import { PurchaseOrder } from '../purchasing-ui.types';
import { PurchaseOrderFormComponent } from './purchase-order-form.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));
jest.mock('@gauzy/ui-core/shared', () => require('../../testing/ui-core-shared.mock'));

describe('PurchaseOrderFormComponent', () => {
	function writeNew() {
		const api = {
			createOrder: jest.fn((): unknown => of(purchaseOrder({ id: 'order-9', number: 'PO-0009' }))) as jest.Mock
		};
		const rendered = renderPage(PurchaseOrderFormComponent, { api });
		const fillIn = () => {
			rendered.page.pickVendor('vendor-1');
			rendered.page.warehouseId.set('warehouse-1');
			rendered.page.pickVariant(rendered.page.rows()[0].key, 'variant-a');
			rendered.fixture.detectChanges();
			rendered.type('line-quantity', '2,5');
		};
		return { ...rendered, api, fillIn };
	}

	function edit(order: Partial<PurchaseOrder> = {}) {
		const api = {
			order: jest.fn(() => of(purchaseOrder(order))),
			updateOrder: jest.fn((): unknown => of(purchaseOrder(order))) as jest.Mock
		};
		return { ...renderPage(PurchaseOrderFormComponent, { api, params: { id: 'order-1' } }), api };
	}

	describe('a new order', () => {
		it('sends exact decimals, and leaves to the API what was left empty', () => {
			const { api, fillIn, click, navigate, toastr } = writeNew();
			fillIn();
			click('save');
			expect(api.createOrder).toHaveBeenCalledWith(
				{
					organizationId: 'org-1',
					tenantId: 'tenant-1',
					vendorId: 'vendor-1',
					warehouseId: 'warehouse-1',
					currency: 'USD',
					lines: [{ variantId: 'variant-a', quantity: '2.5' }]
				},
				expect.any(String)
			);
			expect(toastr.success).toHaveBeenCalledWith('PURCHASING.ORDERS.CREATED', { number: 'PO-0009' });
			expect(navigate).toHaveBeenCalledWith(['/pages/purchasing/purchase-orders', 'order-9']);
		});

		it('sends every field that was filled in', () => {
			const { api, fillIn, type, click } = writeNew();
			fillIn();
			type('line-cost', '4.123456');
			type('line-discount', '0.10');
			type('line-tax', '7.7');
			type('line-note', ' blue ');
			type('expected', '2027-01-15');
			type('reference', 'Q-77');
			type('payment-days', '30');
			type('shipping', '12,50');
			type('note', 'Ring the bell');
			click('save');
			expect(api.createOrder.mock.calls[0][0]).toMatchObject({
				expectedAt: '2027-01-15',
				vendorReference: 'Q-77',
				paymentTermsDaysSnapshot: 30,
				shippingTotal: '12.5',
				note: 'Ring the bell',
				lines: [
					{
						variantId: 'variant-a',
						quantity: '2.5',
						unitCost: '4.123456',
						discountTotal: '0.1',
						taxRate: '0.077',
						note: 'blue'
					}
				]
			});
		});

		it('keeps a cost that was typed before the product was chosen', () => {
			const { fixture, page, type, find } = writeNew();
			type('line-cost', '4');
			page.pickVariant(page.rows()[0].key, 'variant-a');
			fixture.detectChanges();
			expect((find('line-cost') as HTMLInputElement).value).toBe('4');
		});

		it('takes the currency of the vendor, but not over one the user chose', () => {
			const { page } = writeNew();
			expect(page.currency()).toBe('EUR');
			page.pickVendor('vendor-1');
			expect(page.currency()).toBe('USD');
			page.currency.set('EUR');
			page.pickVendor(null);
			page.pickVendor('vendor-1');
			expect(page.currency()).toBe('EUR');
		});

		it('sends nothing until the form is complete, and says what is missing', () => {
			const { api, click, text } = writeNew();
			click('save');
			expect(api.createOrder).not.toHaveBeenCalled();
			expect(text('problems')).toContain('PURCHASING.VALIDATION.HEADER');
			expect(text('problems')).toContain('PURCHASING.VALIDATION.NO_LINE');
		});

		it.each([
			['line-quantity', '0'],
			['line-quantity', '1.1234567'],
			['line-cost', 'four'],
			['line-cost', '1,200'],
			['line-discount', '-1'],
			['line-tax', '7%']
		])('does not send a line with %s %s', (field, value) => {
			const { api, fillIn, type, click, text, find } = writeNew();
			fillIn();
			type(field, value);
			click('save');
			expect(api.createOrder).not.toHaveBeenCalled();
			expect(text('problems')).toBe('PURCHASING.VALIDATION.LINES');
			expect(find(field)?.getAttribute('aria-invalid')).toBe('true');
		});

		it('refuses the same product on two lines, and leaves an empty line out', () => {
			const { fixture, page, api, fillIn, type, click, text } = writeNew();
			fillIn();
			click('add-line');
			click('add-line');
			page.pickVariant(page.rows()[1].key, 'variant-a');
			fixture.detectChanges();
			type('line-quantity', '1', 1);
			click('save');
			expect(text('problems')).toBe('PURCHASING.VALIDATION.DUPLICATE');

			page.pickVariant(page.rows()[1].key, 'variant-b');
			click('save');
			expect(api.createOrder.mock.calls[0][0].lines).toEqual([
				{ variantId: 'variant-a', quantity: '2.5' },
				{ variantId: 'variant-b', quantity: '1' }
			]);
		});

		it('shows a refusal, keeps what was typed, and asks anew: the API repeats a refusal under its key', () => {
			const { api, fillIn, click, text, page } = writeNew();
			api.createOrder.mockReturnValue(
				throwError(() => refusal(400, 'VENDOR_TERM_NOT_FOUND: no price for the variant'))
			);
			fillIn();
			click('save');
			expect(text('error')).toBe('PURCHASING.ERRORS.PURCHASE_ORDER_LINE_COST_REQUIRED no price for the variant');
			expect(page.rows()[0].quantity).toBe('2,5');

			// The price was entered on another page in the meantime.
			click('save');
			expect(api.createOrder).toHaveBeenCalledTimes(2);
			const keys = api.createOrder.mock.calls.map(([, key]) => key);
			expect(keys[1]).not.toBe(keys[0]);
		});

		it('sends an order no answer came back for again under its key, so it is not raised twice', () => {
			const { api, fillIn, type, click } = writeNew();
			api.createOrder.mockReturnValue(throwError(() => NO_ANSWER));
			fillIn();
			click('save');
			click('save');
			type('line-cost', '4');
			click('save');
			expect(api.createOrder).toHaveBeenCalledTimes(3);
			const keys = api.createOrder.mock.calls.map(([, key]) => key);
			expect(keys[1]).toBe(keys[0]);
			expect(keys[2]).not.toBe(keys[0]);
		});

		it.each([
			['opens', (saved$: Subject<unknown>) => saved$.next(purchaseOrder({ id: 'order-9' }))],
			['explains', (saved$: Subject<unknown>) => saved$.error(refusal(500))]
		])('neither %s in another organization what was saved in the one before', (_, answer) => {
			const { api, fixture, store, fillIn, click, find, navigate, toastr } = writeNew();
			const saved$ = new Subject<unknown>();
			api.createOrder.mockReturnValue(saved$);
			fillIn();
			click('save');
			store.selectedOrganization$.next({ id: 'org-2', tenantId: 'tenant-1', currency: 'CHF' });
			answer(saved$);
			fixture.detectChanges();
			expect(navigate).not.toHaveBeenCalled();
			expect(toastr.success).not.toHaveBeenCalled();
			expect(find('error')).toBeNull();
			expect((find('save') as HTMLButtonElement).disabled).toBe(false);
		});

		it('says so when the products or warehouses cannot be read', () => {
			const catalog = catalogOf();
			catalog.variants.mockReturnValue(throwError(() => refusal(403)) as never);
			const { find } = renderPage(PurchaseOrderFormComponent, { api: {}, catalog });
			expect(find('choices-failed')).not.toBeNull();
		});
	});

	describe('a draft', () => {
		it('sends only what changed, on the version it was read at', () => {
			const { api, type, click } = edit({ note: 'Old', vendorReference: 'Q-77 ' });
			type('note', 'New');
			click('save');
			expect(api.updateOrder).toHaveBeenCalledWith('order-1', 3, { note: 'New' });
		});

		it('sends nothing when nothing changed, so an approval stands', () => {
			const { api, click, navigate } = edit({ approvedAt: '2026-12-20T00:00:00.000Z' });
			click('save');
			expect(api.updateOrder).not.toHaveBeenCalled();
			expect(navigate).toHaveBeenCalledWith(['/pages/purchasing/purchase-orders', 'order-1']);
		});

		it('sends all the lines when one of them changed, each in the unit it was written in', () => {
			const { api, type, click } = edit({
				lines: [
					orderLine('a', { unitId: 'unit-1', conversionFactor: '12.000000', taxRate: '0.077000' }),
					orderLine('b')
				]
			});
			type('line-quantity', '11', 0);
			click('save');
			expect(api.updateOrder).toHaveBeenCalledWith('order-1', 3, {
				lines: [
					{
						variantId: 'variant-a',
						quantity: '11',
						unitId: 'unit-1',
						conversionFactor: '12.000000',
						unitCost: '4.2',
						taxRate: '0.077'
					},
					{ variantId: 'variant-b', quantity: '10', unitCost: '4.2' }
				]
			});
		});

		it('lets the API price a line again that it priced itself, and shows the price it had', () => {
			const { api, find, type, click } = edit({
				lines: [orderLine('a', { metadata: { pricing: { source: 'TERM', discountStated: false } } })]
			});
			expect((find('line-cost') as HTMLInputElement).value).toBe('');
			expect((find('line-cost') as HTMLInputElement).placeholder).toBe('4.2');
			type('line-quantity', '200');
			click('save');
			expect(api.updateOrder).toHaveBeenCalledWith('order-1', 3, {
				lines: [{ variantId: 'variant-a', quantity: '200' }]
			});
		});

		it('does not charge for another product what the one before cost', () => {
			const { fixture, page, api, click } = edit({
				lines: [
					orderLine('a', {
						discountTotal: '5.000000',
						taxRate: '0.077000',
						metadata: { pricing: { source: 'MANUAL', discountStated: true } }
					})
				]
			});
			page.pickVariant(page.rows()[0].key, 'variant-b');
			fixture.detectChanges();
			click('save');
			expect(api.updateOrder.mock.calls[0][2]).toEqual({
				lines: [{ variantId: 'variant-b', quantity: '10', taxRate: '0.077' }]
			});
		});

		it('leaves a discount from the terms to the API again, and shows the one it had for that quantity', () => {
			const { api, find, type, click } = edit({
				lines: [
					orderLine('a', {
						discountTotal: '5.000000',
						metadata: { pricing: { source: 'TERM', discountStated: false } }
					})
				]
			});
			const discount = find('line-discount') as HTMLInputElement;
			expect(discount.value).toBe('');
			expect(discount.placeholder).toBe('5');
			type('line-quantity', '100');
			expect(discount.placeholder).toBe('PURCHASING.ORDERS.AUTOMATIC');
			click('save');
			expect(api.updateOrder.mock.calls[0][2]).toEqual({
				lines: [{ variantId: 'variant-a', quantity: '100' }]
			});
		});

		it.each([
			['stated on a line the terms price', { source: 'TERM', discountStated: true }, '5'],
			['of nothing, stated where the terms give one', { source: 'TERM', discountStated: true }, '0'],
			['stated with the price of the line', { source: 'MANUAL', discountStated: true }, '5'],
			['of a line that does not tell who stated it', { source: 'TERM' }, '5'],
			['of nothing on a line that does not tell who stated it', { source: 'TERM' }, '0']
		] as const)('keeps a discount %s, whatever the quantity', (_, pricing, discount) => {
			const { api, type, click, find } = edit({
				lines: [orderLine('a', { discountTotal: `${discount}.000000`, metadata: { pricing } })]
			});
			expect((find('line-discount') as HTMLInputElement).value).toBe(discount);
			type('line-quantity', '100');
			click('save');
			expect(api.updateOrder.mock.calls[0][2].lines[0]).toMatchObject({
				quantity: '100',
				discountTotal: discount
			});
		});

		it('warns that saving withdraws the approval, and that changed lines lose their own dates', () => {
			const { find, type } = edit({
				approvedAt: '2026-12-20T00:00:00.000Z',
				lines: [orderLine('a', { expectedAt: '2027-01-05T00:00:00.000Z' })]
			});
			expect(find('approval-notice')).not.toBeNull();
			expect(find('dates-cleared')).toBeNull();
			type('line-quantity', '11');
			expect(find('dates-cleared')).not.toBeNull();
		});

		it('shows the expected date as the day it names, also west of UTC, and does not call it lost', () => {
			inZone(WEST, () => {
				const { fixture, find, type } = edit({ expectedAt: '2027-01-05T00:00:00.000Z' });
				const shown = fixture.nativeElement.querySelector('#order-expected') as HTMLInputElement;
				expect(shown.value).toBe('2027-01-05');
				type('line-quantity', '11');
				expect(find('dates-cleared')).toBeNull();
			});
		});

		it('keeps the vendor, the warehouse and the currency of the order', () => {
			const { find } = edit();
			for (const field of ['vendor', 'warehouse', 'currency']) {
				expect(find(field)?.querySelector('input')?.disabled).toBe(true);
			}
		});

		it('does not take the days to pay back, which the API would not either', () => {
			const { api, type, click, text } = edit({ paymentTermsDaysSnapshot: 30 });
			type('payment-days', '');
			click('save');
			expect(text('problems')).toBe('PURCHASING.VALIDATION.PAYMENT_DAYS');
			type('payment-days', '14');
			click('save');
			expect(api.updateOrder).toHaveBeenCalledWith('order-1', 3, { paymentTermsDaysSnapshot: 14 });
		});

		it('shows a conflict with a change someone else made', () => {
			const { api, type, click, text } = edit();
			api.updateOrder.mockReturnValue(
				throwError(() => refusal(409, 'PURCHASE_ORDER_VERSION_CONFLICT: read it again'))
			);
			type('note', 'New');
			click('save');
			expect(text('error')).toContain('PURCHASING.ERRORS.PURCHASE_ORDER_VERSION_CONFLICT');
		});

		it('does not edit an order that was sent', () => {
			const { find } = edit({ status: 'SENT' });
			expect(find('not-a-draft')).not.toBeNull();
			expect(find('save')).toBeNull();
		});

		it('explains an order that does not exist, and reads it again on request', () => {
			const api = { order: jest.fn((): unknown => throwError(() => refusal(500))) as jest.Mock };
			const { find, click } = renderPage(PurchaseOrderFormComponent, { api, params: { id: 'order-1' } });
			expect(find('load-error')).not.toBeNull();
			api.order.mockReturnValue(of(purchaseOrder()));
			click('retry');
			expect(find('save')).not.toBeNull();
		});
	});
});
