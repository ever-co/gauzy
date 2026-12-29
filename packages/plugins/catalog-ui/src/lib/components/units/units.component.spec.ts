jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../../testing/ui-core-stubs').coreStubs());
jest.mock('@gauzy/ui-core/shared', () => jest.requireActual('../../testing/ui-core-stubs').sharedStubs());

import { NbDialogRef } from '@nebular/theme';
import { of, throwError } from 'rxjs';
import { IUnit, PermissionsEnum } from '@gauzy/contracts';
import { UnitApiService } from '../../services/unit-api.service';
import {
	ALL_PERMISSIONS,
	answering,
	apiError,
	BAG,
	dialogsAnswering,
	GRAM,
	render,
	SCOPE,
	textOf,
	unit,
	WEIGHT
} from '../../testing/catalog-fixtures';
import { UnitFormDialogComponent } from './unit-form-dialog.component';
import { UnitsComponent } from './units.component';
import { isFactor, plainFactor, typedFactor } from './unit-values';

describe('A factor', () => {
	it.each([
		['25000.000000000000', '25000'],
		['28.349523125000', '28.349523125'],
		['100', '100'],
		[null, '']
	])('kept as %j reads %j', (kept, plain) => {
		expect(plainFactor(kept)).toBe(plain);
	});

	it.each(['1', '453.59237', '28,349523125', ' 12 ', '1.000000000001'])('may be %j', (typed) => {
		expect(isFactor(typed)).toBe(true);
	});

	it.each(['', '0', '0.5', '-2', '1e3', '1.2.3', 'twelve', '1.0000000000001'])('may not be %j', (typed) => {
		expect(isFactor(typed)).toBe(false);
	});

	it('typed with a decimal comma is sent with a point', () => {
		expect(typedFactor(' 28,35 ')).toBe('28.35');
	});
});

describe('The units', () => {
	const KILO = unit('kg', { name: 'Kilogram', symbol: 'kg', factor: '1000.000000000000', isSystem: true });

	function open(permissions = ALL_PERMISSIONS, answer: unknown = true) {
		const api = {
			families: jest.fn(() => of([WEIGHT])),
			units: jest.fn(() => of([BAG, KILO, GRAM])),
			archive: answering(null)
		};
		const dialogs = dialogsAnswering(answer);
		const page = render(UnitsComponent, {
			permissions,
			providers: [{ provide: UnitApiService, useValue: api }, dialogs.provider]
		});
		return { api, dialogs, page };
	}

	it('stand in their family, smallest first, with what each equals', () => {
		const { api, page } = open();
		expect(api.units).toHaveBeenCalledWith(SCOPE);
		const rows = [...(page.find('family-WEIGHT')?.querySelectorAll('tbody tr') ?? [])];
		expect(rows.map((row) => row.getAttribute('data-test'))).toEqual(['unit-g', 'unit-kg', 'unit-bag']);
		expect(textOf(rows[0])).toContain('The family is measured in it');
		expect(textOf(rows[1])).toContain('1000');
		expect(textOf(rows[2])).toContain('25000 Whole numbers');
		expect(textOf(page.find('family-WEIGHT')?.querySelector('thead'))).toContain('Equals, in Gram');
	});

	it('are archived after a question, except those the app works with and the one measured in', () => {
		const { api, dialogs, page } = open();
		expect(page.find('archive', page.find('unit-g') as Element)).toBeNull();
		expect(page.find('archive', page.find('unit-kg') as Element)).toBeNull();
		page.click('archive', page.find('unit-bag'));
		const { context } = dialogs.open.mock.calls[0][1] as { context: { data: { message: string } } };
		expect(context.data.message).toContain('Archive Bag of 25 kg?');
		expect(api.archive).toHaveBeenCalledWith('unit-bag');
		expect(api.units).toHaveBeenCalledTimes(2);
	});

	it('stay when the question is answered with no', () => {
		const { api, page } = open(ALL_PERMISSIONS, false);
		page.click('archive', page.find('unit-bag'));
		expect(api.archive).not.toHaveBeenCalled();
	});

	it('open in a form that knows the family and the unit it is measured in, and are read again after it', () => {
		const { api, dialogs, page } = open(ALL_PERMISSIONS, BAG);
		page.click('edit', page.find('unit-bag'));
		expect(dialogs.open).toHaveBeenCalledWith(
			UnitFormDialogComponent,
			expect.objectContaining({ context: { scope: SCOPE, family: WEIGHT, reference: GRAM, unit: BAG } })
		);
		expect(api.units).toHaveBeenCalledTimes(2);
	});

	it('are only shown to a person who may not edit them', () => {
		const { page } = open([PermissionsEnum.PRODUCTS_VIEW, PermissionsEnum.UNITS_VIEW]);
		expect(page.find('unit-bag')).not.toBeNull();
		for (const control of ['new', 'edit', 'archive']) expect(page.find(control)).toBeNull();
	});
});

describe('The form of a unit', () => {
	function open(edited: IUnit | null) {
		const api = {
			create: answering(BAG),
			update: answering(BAG)
		};
		const ref = { close: jest.fn() };
		const page = render(UnitFormDialogComponent, {
			providers: [
				{ provide: UnitApiService, useValue: api },
				{ provide: NbDialogRef, useValue: ref }
			],
			inputs: { scope: SCOPE, family: WEIGHT, reference: GRAM, unit: edited }
		});
		const save = () => {
			page.el.querySelector('form')?.dispatchEvent(new Event('submit'));
			page.settle();
		};
		return { api, page, ref, save };
	}

	it('makes a unit in the family it was opened from', () => {
		const { api, page, ref, save } = open(null);
		page.type('name', ' Ounce ');
		page.type('symbol', 'oz');
		page.type('code', 'oz');
		page.type('factor', '28,349523125');
		save();
		expect(api.create).toHaveBeenCalledWith(SCOPE, {
			categoryId: 'weight',
			code: 'oz',
			name: 'Ounce',
			symbol: 'oz',
			factor: '28.349523125',
			decimalPlaces: 0
		});
		expect(ref.close).toHaveBeenCalledWith(BAG);
	});

	it('is not sent until it has a name, a code and a factor of 1 or more', () => {
		const { api, page, save } = open(null);
		page.type('factor', '0.5');
		save();
		expect(page.text('factor-problem')).toBe('Enter a number of 1 or more, with at most 12 decimals');
		expect(page.find('name')?.getAttribute('aria-invalid')).toBe('true');
		expect(page.find('code')?.getAttribute('aria-invalid')).toBe('true');
		expect(api.create).not.toHaveBeenCalled();
	});

	it('changes a unit without its code, and warns before what the unit equals changes', () => {
		const { api, page, save } = open(BAG);
		expect((page.find('code') as HTMLInputElement).disabled).toBe(true);
		expect((page.find('factor') as HTMLInputElement).value).toBe('25000');
		expect(page.find('factor-warning')).toBeNull();
		page.type('factor', '20000');
		expect(page.text('factor-warning')).toContain('Lines entered before keep the old one');
		save();
		expect(api.update).toHaveBeenCalledWith('unit-bag', {
			name: 'Bag of 25 kg',
			symbol: '',
			factor: '20000',
			decimalPlaces: 0
		});
	});

	it('sends no factor when only the name changes: the one it was given may be rounded', () => {
		// 123456789.123456789012 as the API answers it: a number has no room for the last digits.
		const { api, page, save } = open({ ...BAG, factor: 123456789.12345679 as unknown as string });
		page.type('name', 'Bag');
		save();
		expect(api.update).toHaveBeenCalledWith('unit-bag', { name: 'Bag', symbol: '', decimalPlaces: 0 });
	});

	it('takes a new name for a unit whose factor is answered bigger than one may be typed', () => {
		// 999999999999.999999999999 as the API answers it.
		const { api, page, save } = open({ ...BAG, factor: 1000000000000 as unknown as string });
		page.type('name', 'Bag');
		save();
		expect(api.update).toHaveBeenCalledWith('unit-bag', { name: 'Bag', symbol: '', decimalPlaces: 0 });
		page.type('factor', '2000000000000');
		save();
		expect(page.find('factor-problem')).not.toBeNull();
		expect(api.update).toHaveBeenCalledTimes(1);
	});

	it.each(['25000.00', '25000,0'])('takes %j for the factor it has', (typed) => {
		const { api, page, save } = open(BAG);
		page.type('factor', typed);
		expect(page.find('factor-warning')).toBeNull();
		save();
		expect(api.update).toHaveBeenCalledWith('unit-bag', expect.not.objectContaining({ factor: expect.anything() }));
	});

	it('offers and sends no factor for the unit its family is measured in', () => {
		const { api, page, save } = open(GRAM);
		expect(page.find('factor')).toBeNull();
		page.type('name', 'Gramme');
		save();
		expect(api.update).toHaveBeenCalledWith('unit-g', { name: 'Gramme', symbol: 'g', decimalPlaces: 3 });
	});

	it('stays open with the reason when the API refuses', () => {
		const { api, page, ref, save } = open(BAG);
		api.update.mockReturnValue(throwError(() => apiError(400, 'This code is taken.')));
		save();
		expect(textOf(page.el)).toContain('The change was not saved. This code is taken.');
		expect(ref.close).not.toHaveBeenCalled();
	});
});
