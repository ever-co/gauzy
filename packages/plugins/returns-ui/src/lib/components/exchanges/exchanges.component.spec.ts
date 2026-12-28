import { of } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { IOrderExchange } from '../../models/returns.model';
import {
	exchange,
	lookupMock,
	openDialog,
	orderBrief,
	pageOf,
	renderPage,
	textOf
} from '../../testing/returns-fixtures';
import { ExchangeDetailComponent } from './exchange-detail.component';
import { ExchangesComponent } from './exchanges.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

const ALL = [PermissionsEnum.EXCHANGES_RESOLVE, PermissionsEnum.EXCHANGES_CREATE];

describe('ExchangesComponent', () => {
	it('shows what goes out and who pays the difference', () => {
		const exchanges = jest.fn(() =>
			of(
				pageOf(
					exchange({ differenceDue: '4.000000' }),
					exchange({ id: 'exchange-2', differenceDue: '-4.000000' }),
					exchange({ id: 'exchange-3', differenceDue: '0.000000' }),
					exchange({ id: 'exchange-4' })
				)
			)
		);
		const lookup = { ...lookupMock(), orders: () => of(new Map([['order-1', orderBrief()]])) };
		const page = renderPage(ExchangesComponent, { api: { exchanges }, lookup });
		const cells = (id: string) => Array.from(page.find(`exchange-${id}`)?.querySelectorAll('th, td') ?? [], textOf);
		expect(cells('exchange-1')).toEqual([
			'EXC-0007',
			'Requested',
			'SO-1042',
			'Ada Lovelace',
			'2',
			'Customer pays $4.00',
			'Dec 22, 2026'
		]);
		expect(cells('exchange-2')[5]).toBe('Customer gets back $4.00');
		expect(cells('exchange-3')[5]).toBe('None');
		expect(cells('exchange-4')[5]).toBe('Known once approved');
	});
});

describe('ExchangeDetailComponent', () => {
	function setup(record: Partial<IOrderExchange> = {}, permissions = ALL) {
		const api = {
			exchange: jest.fn(() => of(exchange(record))),
			approveExchange: jest.fn(() => of({})),
			rejectExchange: jest.fn(() => of({})),
			cancelExchange: jest.fn(() => of({})),
			closeExchange: jest.fn(() => of({}))
		};
		const lookup = {
			...lookupMock(),
			order: () => of(orderBrief()),
			variants: jest.fn(() => of(new Map([['variant-9', 'SOCK-L']])))
		};
		return {
			api,
			lookup,
			page: renderPage(ExchangeDetailComponent, { api, lookup, permissions, id: 'exchange-1' })
		};
	}

	it.each([
		['REQUESTED', ALL, ['approve', 'reject', 'cancel']],
		['APPROVED', ALL, ['close', 'reject', 'cancel']],
		['REJECTED', ALL, []],
		['REQUESTED', [PermissionsEnum.EXCHANGES_CREATE], ['cancel']],
		['REQUESTED', [], []]
	] as const)('offers a %s exchange, with %j, %j', (status, permissions, expected) => {
		expect(setup({ status }, [...permissions]).page.actions()).toEqual(expected);
	});

	it('names the goods going out, which are not on the order, by their reference', () => {
		const { page, lookup } = setup();
		expect(lookup.variants).toHaveBeenCalledWith(['variant-9']);
		const cells = Array.from(page.find('line-exchange-line-1')?.querySelectorAll('th, td') ?? [], textOf);
		expect(cells).toEqual(['SOCK-L', '2', '$12.00']);
		expect(page.find('return')?.querySelector('a')?.getAttribute('href')).toBe('/pages/sales/returns/return-1');
	});

	it('names goods that were put on the exchange while it was open', () => {
		const { page, api, lookup } = setup();
		const [first] = exchange().lines ?? [];
		const lines = [first, { ...first, id: 'exchange-line-2', variantId: 'variant-10' }];
		api.exchange.mockReturnValue(of(exchange({ status: 'APPROVED', lines })));
		lookup.variants.mockReturnValue(
			of(
				new Map([
					['variant-9', 'SOCK-L'],
					['variant-10', 'SOCK-XL']
				])
			)
		);
		page.click('action-approve');
		openDialog().click('confirm');
		page.fixture.detectChanges();
		expect(lookup.variants).toHaveBeenLastCalledWith(['variant-9', 'variant-10']);
		expect(page.text('line-exchange-line-2')).toContain('SOCK-XL');
	});

	it('says that a reason takes the place of the note, which is where the API keeps it', () => {
		const { page } = setup({ note: 'Wants them by Friday' });
		page.click('action-reject');
		expect(textOf(openDialog().find('replaces'))).toBe('This replaces what is on record: Wants them by Friday');
	});

	it('approves, closes and cancels', () => {
		const { page, api } = setup();
		page.click('action-approve');
		openDialog().click('confirm');
		page.fixture.detectChanges();
		expect(api.approveExchange).toHaveBeenCalledWith('exchange-1', '');
		expect(page.text('outcome')).toBe('The exchange is approved.');
		page.click('action-cancel');
		openDialog().type('text', 'Kept them');
		openDialog().click('confirm');
		expect(api.cancelExchange).toHaveBeenCalledWith('exchange-1', 'Kept them');
	});

	it('says what is missing instead of asking the API to refuse it', () => {
		const { page } = setup({ returnId: null, return: null });
		expect(page.text('blocker')).toContain('linked to the return');
		expect(page.find('action-approve')?.getAttribute('aria-disabled')).toBe('true');
		page.click('action-approve');
		expect(openDialog().root()).toBeNull();
	});

	it('does not say it to somebody who could not approve it anyway', () => {
		const { page } = setup({ returnId: null, return: null }, [PermissionsEnum.EXCHANGES_CREATE]);
		expect(page.find('blocker')).toBeNull();
	});

	it('rejects only with a reason', () => {
		const { page, api } = setup();
		page.click('action-reject');
		openDialog().click('confirm');
		expect(api.rejectExchange).not.toHaveBeenCalled();
		openDialog().type('text', 'Sold out');
		openDialog().click('confirm');
		expect(api.rejectExchange).toHaveBeenCalledWith('exchange-1', 'Sold out');
	});
});
