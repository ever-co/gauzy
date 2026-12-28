jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../../testing/ui-core-stubs').coreStubs());
jest.mock('@gauzy/ui-core/shared', () => jest.requireActual('../../testing/ui-core-stubs').sharedStubs());

import { By } from '@angular/platform-browser';
import { of } from 'rxjs';
import { ITag, PermissionsEnum } from '@gauzy/contracts';
import { ALL_PERMISSIONS, render } from '../../testing/catalog-fixtures';
import { VariantTagsComponent } from './variant-tags.component';

const RED = { id: 'red', name: 'Red' } as ITag;
const NEW = { id: 'new', name: 'New' } as ITag;

describe('The tags of a variant', () => {
	function open(permissions = ALL_PERMISSIONS) {
		const api = {
			variantTags: jest.fn(() => of([{ tagId: 'red', tag: RED }])),
			replaceVariantTags: jest.fn((_id: string, ids: string[]) =>
				of(ids.map((tagId) => ({ tagId, tag: tagId === 'red' ? RED : NEW })))
			)
		};
		const page = render(VariantTagsComponent, { api, permissions, inputs: { variantId: 'mug-red' } });
		const input = () => page.fixture.debugElement.query(By.css('ga-tags-color-input')).componentInstance;
		const pick = (tags: ITag[]) => {
			input().selectedTagsEvent.emit(tags);
			page.settle();
		};
		return { api, page, input, pick };
	}

	it('are saved as picked', () => {
		const { api, page, input, pick } = open();
		expect(input().selectedTags).toEqual([RED]);
		expect(page.find('save-tags')).toBeNull();
		pick([RED, NEW]);
		page.click('save-tags');
		expect(api.replaceVariantTags).toHaveBeenCalledWith('mug-red', ['red', 'new']);
		expect(page.find('save-tags')).toBeNull();
	});

	it('go back to the saved ones when the change is left', () => {
		const { api, page, input, pick } = open();
		pick([NEW]);
		page.click('discard-tags');
		expect(input().selectedTags).toEqual([RED]);
		expect(api.replaceVariantTags).not.toHaveBeenCalled();
	});

	it('are only named to a person who may not edit products', () => {
		const { page } = open([PermissionsEnum.PRODUCTS_VIEW]);
		expect(page.text('tag-names')).toBe('Red');
		expect(page.find('tags')).toBeNull();
	});
});
