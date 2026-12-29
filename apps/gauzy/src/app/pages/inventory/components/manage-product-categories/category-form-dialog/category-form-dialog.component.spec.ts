import { HttpErrorResponse } from '@angular/common/http';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { NbDialogRef } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom, map, of, Subject } from 'rxjs';
import { ImageAssetService, ProductCategoryService, Store } from '@gauzy/ui-core/core';
import { LanguageSelectorModule } from '@gauzy/ui-core/shared';
import { CategoryFormDialogComponent } from './category-form-dialog.component';
import { ICategoryRow, possibleParents } from './category-parents';

// cspell:ignore Becher Trinken
const row = (id: string, parentId: string | null = null, sortOrder = 0) =>
	({ id, name: id, parentId, sortOrder }) as ICategoryRow;

const ROWS = [row('kitchen', null, 1), row('mugs', 'kitchen'), row('enamel', 'mugs'), row('garden', null, 0)];

const SCOPE = { organizationId: 'org-1', tenantId: 'tenant-1' };

const MUGS = {
	id: 'mugs',
	parentId: 'kitchen',
	sortOrder: 3,
	imageId: 'old-image',
	imageUrl: '/old.png',
	translations: [
		{ languageCode: 'en', name: 'Mugs', description: 'To drink from' },
		{ languageCode: 'fr', name: 'Tasses', description: '' }
	]
};

/** The app's language list, of which the dialog uses the language it shows and the event with the one chosen. */
@Component({ selector: 'ngx-language-selector', template: '' })
class LanguageSelectorStubComponent {
	@Input() size?: string;
	@Input() template?: string;
	@Input() selectedLanguageCode?: string;
	@Output() selectedLanguageEvent = new EventEmitter<string>();
}

describe('possibleParents', () => {
	const drawn = (id: string | null) =>
		possibleParents(ROWS, id).map(({ id: parent, depth }) => '-'.repeat(depth) + parent);

	it('reads as the tree does, in the order of each level', () => {
		expect(drawn(null)).toEqual(['garden', 'kitchen', '-mugs', '--enamel']);
	});

	it('leaves out the category itself and everything under it', () => {
		expect(drawn('mugs')).toEqual(['garden', 'kitchen']);
	});

	it('names one that has no name in the language of the person by another it has', () => {
		const translations = [
			{ languageCode: 'fr', name: '' },
			{ languageCode: 'de', name: 'Becher' }
		];
		const unnamed = { ...row('mugs'), name: undefined, translations } as unknown as ICategoryRow;
		expect(possibleParents([unnamed], null)).toEqual([{ id: 'mugs', name: 'Becher', depth: 0 }]);
	});

	it('keeps one whose parent is not in the list', () => {
		expect(possibleParents([row('lost', 'gone')], null)).toEqual([{ id: 'lost', name: 'lost', depth: 0 }]);
	});
});

describe('CategoryFormDialogComponent', () => {
	async function open(category: object | null, mayUpload = true) {
		const api = {
			getAllTranslated: jest.fn(() => of({ items: ROWS, total: ROWS.length })),
			create: jest.fn(async (created: object) => created),
			update: jest.fn(async (changed: object) => changed)
		};
		const images = { upload: jest.fn(async () => ({ id: 'new-image', fullUrl: '/new.png' })) };
		const ref = { close: jest.fn() };
		const store = {
			preferredLanguage: 'en',
			selectedOrganization: { id: SCOPE.organizationId },
			user: { tenantId: SCOPE.tenantId },
			hasAnyPermission: () => mayUpload
		};
		TestBed.configureTestingModule({
			imports: [CategoryFormDialogComponent],
			providers: [
				{ provide: NbDialogRef, useValue: ref },
				{ provide: Store, useValue: store }
			]
		}).overrideComponent(CategoryFormDialogComponent, {
			remove: { imports: [LanguageSelectorModule], providers: [ImageAssetService, ProductCategoryService] },
			add: {
				imports: [LanguageSelectorStubComponent],
				providers: [
					{ provide: ImageAssetService, useValue: images },
					{ provide: ProductCategoryService, useValue: api }
				]
			}
		});
		TestBed.inject(TranslateService).use('en');
		const fixture = TestBed.createComponent(CategoryFormDialogComponent);
		fixture.componentRef.setInput('category', category);
		const settle = async () => {
			fixture.detectChanges();
			await fixture.whenStable();
			fixture.detectChanges();
		};
		await settle();
		const el: HTMLElement = fixture.nativeElement;
		const find = (test: string) => el.querySelector<HTMLInputElement>(`[data-test="${test}"]`);
		return {
			api,
			images,
			ref,
			find,
			fixture,
			settle,
			type: (test: string, text: string) => {
				const field = find(test) as HTMLInputElement;
				field.value = text;
				field.dispatchEvent(new Event('input'));
				fixture.detectChanges();
			},
			speak: (language: string) => {
				const selector = fixture.debugElement.query(By.directive(LanguageSelectorStubComponent));
				selector.componentInstance.selectedLanguageEvent.emit(language);
				fixture.detectChanges();
			},
			save: async () => {
				el.querySelector('form')?.dispatchEvent(new Event('submit'));
				await settle();
			}
		};
	}

	it('makes a category with its place and its name in each language typed', async () => {
		const { api, ref, save, speak, type } = await open(null);
		type('order', '4');
		type('name', ' Mugs ');
		speak('de');
		type('name', 'Becher');
		type('description', 'Zum Trinken');
		await save();
		expect(api.create).toHaveBeenCalledWith({
			...SCOPE,
			parentId: null,
			sortOrder: 4,
			translations: [
				{ ...SCOPE, languageCode: 'en', name: 'Mugs', description: '' },
				{ ...SCOPE, languageCode: 'de', name: 'Becher', description: 'Zum Trinken' }
			]
		});
		expect(ref.close).toHaveBeenCalledWith('Mugs');
	});

	it('shows the texts of the language chosen, and names the languages there are', async () => {
		const { find, speak } = await open(MUGS);
		expect(find('name')?.value).toBe('Mugs');
		expect(find('description')?.value).toBe('To drink from');
		speak('fr');
		expect(find('name')?.value).toBe('Tasses');
		speak('es');
		expect(find('name')?.value).toBe('');
		expect(find('named')).not.toBeNull();
	});

	it('moves a category to the top level and leaves the picture it does not touch out of the request', async () => {
		const { api, fixture, save } = await open(MUGS);
		fixture.componentInstance['form'].controls.parentId.setValue(null);
		await save();
		const change = api.update.mock.calls[0][0] as Record<string, unknown>;
		expect(change).toMatchObject({ id: 'mugs', parentId: null, sortOrder: 3 });
		expect(change['translations']).toHaveLength(2);
		expect(change).not.toHaveProperty('imageId');
		expect(change).not.toHaveProperty('imageUrl');
	});

	it('takes a language away when its name and description are cleared', async () => {
		const { api, save, speak, type } = await open(MUGS);
		speak('fr');
		type('name', '');
		await save();
		const [{ translations }] = api.update.mock.calls[0] as [{ translations: { languageCode: string }[] }];
		expect(translations.map(({ languageCode }) => languageCode)).toEqual(['en']);
	});

	it('closes with the name in another language when the one of the person was taken away', async () => {
		const { api, ref, save, type } = await open(MUGS);
		type('name', '');
		type('description', '');
		await save();
		expect(api.update).toHaveBeenCalledTimes(1);
		expect(ref.close).toHaveBeenCalledWith('Tasses');
	});

	it('closes with the name it sent, whatever is typed before the answer', async () => {
		const { api, ref, save, settle, type } = await open(null);
		const answer = new Subject<void>();
		api.create.mockImplementation((created) => firstValueFrom(answer.pipe(map(() => created))));
		type('name', 'Mugs');
		await save();
		type('name', '');
		expect(ref.close).not.toHaveBeenCalled();
		answer.next();
		await settle();
		expect(ref.close).toHaveBeenCalledWith('Mugs');
	});

	it('stays open until the save is answered, on Cancel and on Escape', async () => {
		const { api, find, ref, save, settle, type } = await open(null);
		const answer = new Subject<void>();
		api.create.mockImplementation((created) => firstValueFrom(answer.pipe(map(() => created))));
		type('name', 'Mugs');
		await save();
		find('cancel')?.click();
		document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }));
		expect(ref.close).not.toHaveBeenCalled();
		answer.next();
		await settle();
		expect(ref.close.mock.calls).toEqual([['Mugs']]);
	});

	it('closes without a name on Escape, also while a picture is uploaded', async () => {
		const { find, images, ref, settle } = await open(MUGS);
		images.upload.mockImplementation(() => new Promise(() => undefined));
		const field = find('upload') as HTMLInputElement;
		Object.defineProperty(field, 'files', { value: [new File(['x'], 'mug.png')] });
		field.dispatchEvent(new Event('change'));
		await settle();
		document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }));
		expect(ref.close.mock.calls).toEqual([[]]);
	});

	it('removes the picture', async () => {
		const { api, find, fixture, save } = await open(MUGS);
		expect(find('image')?.getAttribute('src')).toBe('/old.png');
		find('remove-image')?.click();
		fixture.detectChanges();
		expect(find('image')).toBeNull();
		await save();
		expect(api.update).toHaveBeenCalledWith(expect.objectContaining({ imageId: null, imageUrl: null }));
	});

	it('uploads a picture into the image library and saves the category with it', async () => {
		const { api, find, images, save, settle } = await open(MUGS);
		const file = new File(['x'], 'mug.png');
		const field = find('upload') as HTMLInputElement;
		Object.defineProperty(field, 'files', { value: [file] });
		field.dispatchEvent(new Event('change'));
		await settle();
		expect(images.upload).toHaveBeenCalledWith(file, 'inventory_product_category_pictures', SCOPE);
		expect(find('image')?.getAttribute('src')).toBe('/new.png');
		await save();
		expect(api.update).toHaveBeenCalledWith(expect.objectContaining({ imageId: 'new-image' }));
	});

	it('offers no upload to a person who may not add to the image library', async () => {
		const { find } = await open(MUGS, false);
		expect(find('upload')).toBeNull();
	});

	it('is not sent without a name, or with a description in a language that has none', async () => {
		const { api, find, fixture, save, speak, type } = await open(null);
		await save();
		expect(find('name-problem')).not.toBeNull();
		type('name', 'Mugs');
		speak('de');
		type('description', 'Zum Trinken');
		speak('en');
		await save();
		expect(find('name-problem')).not.toBeNull();
		expect(fixture.componentInstance['language']()).toBe('de');
		expect(api.create).not.toHaveBeenCalled();
	});

	it('stays open with the words of the API when it refuses', async () => {
		const { api, find, ref, save } = await open(MUGS);
		const error = { message: 'A category cannot be its own parent.', code: 'PRODUCT_CATEGORY_CYCLE' };
		api.update.mockImplementation(async () => {
			throw new HttpErrorResponse({ status: 400, error });
		});
		await save();
		expect(find('refused')?.textContent).toContain('A category cannot be its own parent.');
		expect(ref.close).not.toHaveBeenCalled();
		expect(find('save')?.disabled).toBe(false);
	});
});
