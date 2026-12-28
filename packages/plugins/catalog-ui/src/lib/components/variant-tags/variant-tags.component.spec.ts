jest.mock('@gauzy/ui-core/core', () => jest.requireActual('../../testing/ui-core-stubs').coreStubs());
jest.mock('@gauzy/ui-core/shared', () => jest.requireActual('../../testing/ui-core-stubs').sharedStubs());

import { By } from '@angular/platform-browser';
import { Observable, of, Subject } from 'rxjs';
import { ITag, PermissionsEnum } from '@gauzy/contracts';
import { IVariantTag } from '../../models/catalog.model';
import { ALL_PERMISSIONS, render } from '../../testing/catalog-fixtures';
import { VariantTagsComponent } from './variant-tags.component';

const RED = { id: 'red', name: 'Red' } as ITag;
const NEW = { id: 'new', name: 'New' } as ITag;
const SALE = { id: 'sale', name: 'Sale' } as ITag;
const HEAVY = { id: 'heavy', name: 'Heavy' } as ITag;

describe('The tags of a variant', () => {
	function open(permissions = ALL_PERMISSIONS) {
		const api = {
			variantTags: jest.fn(() => of([{ tagId: 'red', tag: RED }] as IVariantTag[])),
			replaceVariantTags: jest.fn<Observable<IVariantTag[]>, [string, string[]]>((_id, ids) =>
				of(ids.map((tagId) => ({ tagId, tag: tagId === 'red' ? RED : NEW })) as IVariantTag[])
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

	it('keep what was picked while they were being saved, to be saved next', () => {
		const { api, page, input, pick } = open();
		const saving = new Subject<IVariantTag[]>();
		api.replaceVariantTags.mockReturnValueOnce(saving);
		pick([RED, NEW]);
		page.click('save-tags');
		pick([NEW, SALE]);
		// Somebody else put one in, too.
		const saved = [
			{ tagId: 'red', tag: RED },
			{ tagId: 'heavy', tag: HEAVY },
			{ tagId: 'new', tag: NEW }
		] as IVariantTag[];
		saving.next(saved);
		page.settle();
		expect(input().selectedTags).toEqual([HEAVY, NEW, SALE]);
		api.variantTags.mockReturnValue(of(saved));
		page.click('save-tags');
		expect(api.replaceVariantTags).toHaveBeenLastCalledWith('mug-red', ['heavy', 'new', 'sale']);
	});

	it('keep one that was being saved while another variant was looked at', () => {
		const { api, page, input, pick } = open();
		const saving = new Subject<IVariantTag[]>();
		api.replaceVariantTags.mockReturnValueOnce(saving);
		pick([RED, NEW]);
		page.click('save-tags');
		for (const id of ['mug-blue', 'mug-red']) {
			page.fixture.componentRef.setInput('variantId', id);
			page.settle();
		}
		pick([RED, SALE]);
		saving.next([
			{ tagId: 'red', tag: RED },
			{ tagId: 'new', tag: NEW }
		] as IVariantTag[]);
		page.settle();
		expect(input().selectedTags).toEqual([RED, NEW, SALE]);
	});

	it('keep one that somebody else put in meanwhile, and one that has no name to show', () => {
		const { api, page, pick } = open();
		api.variantTags.mockReturnValue(
			of([{ tagId: 'red', tag: RED }, { tagId: 'sale', tag: SALE }, { tagId: 'unnamed' }] as IVariantTag[])
		);
		pick([NEW]);
		page.click('save-tags');
		expect(api.replaceVariantTags).toHaveBeenCalledWith('mug-red', ['sale', 'unnamed', 'new']);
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
