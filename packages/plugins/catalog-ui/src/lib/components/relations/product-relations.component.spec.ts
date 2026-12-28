jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../../testing/ui-core-stubs').coreStubs());

import { of, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { IProductRelation, ProductRelationType } from '../../models/catalog.model';
import { ALL_PERMISSIONS, answering, apiError, ITEMS, render, SCOPE, textOf } from '../../testing/catalog-fixtures';
import { ProductRelationsComponent } from './product-relations.component';

const { RELATED, ACCESSORY } = ProductRelationType;

function relation(relatedProductId: string, type: ProductRelationType, position: number): IProductRelation {
	return { id: `${type}-${relatedProductId}`, productId: 'mug', relatedProductId, type, position };
}

describe('The items an item leads to', () => {
	function open(rows: IProductRelation[], permissions = ALL_PERMISSIONS) {
		const api = {
			items: jest.fn(() => of(ITEMS)),
			relations: jest.fn(() => of(rows)),
			createRelation: answering({}),
			moveRelation: answering({}),
			deleteRelation: answering({})
		};
		const page = render(ProductRelationsComponent, { api, permissions, inputs: { productId: 'mug' } });
		const namesOf = (type: ProductRelationType) =>
			[...(page.find(`relations-${type}`)?.querySelectorAll('.name') ?? [])].map(textOf);
		return { api, page, namesOf };
	}

	it('are listed by kind, each kind in its own order', () => {
		const { page, namesOf } = open([
			relation('chair', RELATED, 1),
			relation('lamp', RELATED, 0),
			relation('table', ACCESSORY, 0)
		]);
		expect(namesOf(RELATED)).toEqual(['Desk lamp', 'Oak chair']);
		expect(namesOf(ACCESSORY)).toEqual(['Oak table']);
		expect(page.find('relations-UPSELL')).toBeNull();
	});

	it('get another one after the last of the kind; the item itself and those linked are not offered', () => {
		const { api, page } = open([relation('lamp', RELATED, 4)]);
		const pick = (text: string) => {
			page.type('picker-search', text);
			const button = page.find('picker-matches')?.querySelector('button') as HTMLButtonElement;
			button.click();
			page.settle();
			return button;
		};
		expect(pick('mug').disabled).toBe(true);
		expect(pick('lamp').disabled).toBe(true);
		expect(api.createRelation).not.toHaveBeenCalled();
		pick('chair');
		expect(api.createRelation).toHaveBeenCalledWith(SCOPE, {
			productId: 'mug',
			relatedProductId: 'chair',
			type: RELATED,
			position: 5
		});
		expect(api.relations).toHaveBeenCalledTimes(2);
	});

	it('change places by writing only the ones that moved', () => {
		const { api, page } = open([
			relation('lamp', RELATED, 0),
			relation('chair', RELATED, 1),
			relation('table', RELATED, 2)
		]);
		page.click('down', page.find('relations-RELATED'));
		expect(api.moveRelation.mock.calls).toEqual([
			['RELATED-chair', 0],
			['RELATED-lamp', 1]
		]);
	});

	it('are shown as the API holds them when only some of the places were written', () => {
		const lamp = relation('lamp', RELATED, 0);
		const chair = relation('chair', RELATED, 1);
		const { api, page, namesOf } = open([lamp, chair, relation('table', ACCESSORY, 0)]);
		api.moveRelation.mockReturnValueOnce(of({})).mockReturnValueOnce(throwError(() => apiError(500, 'Not now.')));
		api.relations.mockReturnValue(of([lamp, { ...chair, position: 0 }]));
		page.click('down', page.find('relations-RELATED'));
		expect(textOf(page.el)).toContain('The change was not saved. Not now.');
		expect(namesOf(RELATED)).toEqual(['Desk lamp', 'Oak chair']);
		expect(page.find('relations-ACCESSORY')).toBeNull();
	});

	it('are unlinked, and stay with the reason when the API refuses', () => {
		const { api, page, namesOf } = open([relation('lamp', RELATED, 0)]);
		api.deleteRelation.mockReturnValue(throwError(() => apiError(500, 'Not now.')));
		page.click('remove');
		expect(api.deleteRelation).toHaveBeenCalledWith('RELATED-lamp');
		expect(textOf(page.el)).toContain('The change was not saved. Not now.');
		expect(namesOf(RELATED)).toEqual(['Desk lamp']);
	});

	it('are only shown to a person who may not edit products', () => {
		const { page, namesOf } = open([relation('lamp', RELATED, 0)], [PermissionsEnum.PRODUCTS_VIEW]);
		expect(namesOf(RELATED)).toEqual(['Desk lamp']);
		for (const control of ['remove', 'picker-search', 'type']) expect(page.find(control)).toBeNull();
	});
});
