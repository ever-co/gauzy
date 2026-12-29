import { HttpClient, HttpHeaders, HttpResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { NbDialogService } from '@nebular/theme';
import { NgxPermissionsService } from 'ngx-permissions';
import { BehaviorSubject, delay, Observable, of, Subject, throwError } from 'rxjs';
import { ComponentLayoutStyleEnum } from '@gauzy/contracts';
import { ProductCategoryService, Store, ToastrService } from '@gauzy/ui-core/core';
import { ProductCategoryMutationComponent } from '@gauzy/ui-core/shared';
import { CategoryFormDialogComponent } from './category-form-dialog/category-form-dialog.component';
import { ProductCategoriesComponent } from './product-categories.component';
import { ProductCategoriesModule } from './product-categories.module';

const ORGANIZATION = { id: 'org-1', tenantId: 'tenant-1' };
const KITCHEN = { id: 'kitchen', name: 'Kitchen', description: 'For the kitchen', parentId: null, sortOrder: 2 };
const MUGS = { id: 'mugs', name: 'Mugs', description: 'To drink from', parentId: 'kitchen', sortOrder: 7 };

/** The product categories page as the app draws it, with its own module, table and texts by their keys. */
describe('ProductCategoriesComponent', () => {
	const open = async (features: string[], closedWith: unknown = undefined, all: object[] = [KITCHEN, MUGS]) => {
		const categories = {
			getById: jest.fn(async () => ({ ...MUGS, translations: [{ languageCode: 'en', name: 'Mugs' }] })),
			getAllTranslated: jest.fn<Observable<object>, unknown[]>(() =>
				of({ items: all, total: all.length }).pipe(delay(0))
			),
			delete: jest.fn()
		};
		const http = {
			get: jest.fn(() =>
				of(new HttpResponse({ headers: new HttpHeaders(), body: { items: [MUGS, KITCHEN], total: 2 } })).pipe(
					delay(0)
				)
			)
		};
		const dialogs = {
			open: jest.fn<{ onClose: Observable<unknown> }, unknown[]>(() => ({ onClose: of(closedWith) }))
		};
		const toasts = { success: jest.fn(), danger: jest.fn() };
		const store = {
			user: { id: 'user-1', tenantId: 'tenant-1' },
			selectedOrganization$: new BehaviorSubject(ORGANIZATION),
			selectedEmployee$: of(null),
			preferredLanguage$: new BehaviorSubject('en'),
			componentLayout$: () => of(ComponentLayoutStyleEnum.TABLE),
			hasFeatureEnabled: (feature: string) => features.includes(feature)
		};
		TestBed.configureTestingModule({
			imports: [ProductCategoriesModule],
			providers: [
				{ provide: Store, useValue: store },
				{ provide: HttpClient, useValue: http },
				{ provide: NbDialogService, useValue: dialogs },
				{ provide: ToastrService, useValue: toasts }
			]
		}).overrideProvider(ProductCategoryService, { useValue: categories });
		TestBed.inject(NgxPermissionsService).loadPermissions([
			'ORG_PRODUCT_CATEGORIES_VIEW',
			'ORG_PRODUCT_CATEGORIES_EDIT'
		]);
		const fixture = TestBed.createComponent(ProductCategoriesComponent);
		// The page waits up to 300 ms for the organization, then twice 100 ms, before it reads.
		const settle = async () => {
			for (let round = 0; round < 8; round++) {
				fixture.detectChanges();
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			fixture.detectChanges();
		};
		await settle();
		const table = (row: string) =>
			[...(fixture.nativeElement as HTMLElement).querySelectorAll(row)].map((one) =>
				[...one.children].map((cell) => (cell.textContent ?? '').trim())
			);
		/** The titles of the columns, and the rows without their picture. */
		const titles = () => table('thead tr:first-child')[0];
		const rows = () => table('tbody tr').map(([, ...cells]) => cells);
		return { categories, dialogs, page: fixture.componentInstance, rows, settle, store, titles, toasts };
	};

	describe.each([[[] as string[]], [['FEATURE_CATALOG']]])('with only %j on', (features) => {
		it('shows the columns it always had and reads nothing more', async () => {
			const { categories, page, rows, titles } = await open(features);
			expect(Object.keys((page.settingsSmartTable as { columns: object }).columns)).toEqual([
				'imageUrl',
				'name',
				'description'
			]);
			expect(titles()).toEqual(['INVENTORY_PAGE.IMAGE', 'INVENTORY_PAGE.NAME', 'INVENTORY_PAGE.DESCRIPTION']);
			expect(rows()).toEqual([
				['Mugs', 'To drink from'],
				['Kitchen', 'For the kitchen']
			]);
			expect(categories.getAllTranslated).not.toHaveBeenCalled();
		});

		it('adds and edits in the dialog it always had', async () => {
			const { dialogs, page, settle } = await open(features);
			void page.onAdd();
			await settle();
			void page.onEdit(MUGS as never);
			await settle();
			expect(dialogs.open.mock.calls).toEqual([
				[ProductCategoryMutationComponent],
				[
					ProductCategoryMutationComponent,
					{ context: { productCategory: expect.objectContaining({ id: 'mugs' }) } }
				]
			]);
		});
	});

	describe('with FEATURE_ITEM_MASTER on', () => {
		const ON = ['FEATURE_ITEM_MASTER'];

		it('also shows under which category each one stands, and its order there', async () => {
			const { categories, rows, titles } = await open(ON);
			expect(titles()).toEqual([
				'INVENTORY_PAGE.IMAGE',
				'INVENTORY_PAGE.NAME',
				'INVENTORY_PAGE.DESCRIPTION',
				'INVENTORY_PAGE.PARENT_CATEGORY',
				'INVENTORY_PAGE.CATEGORY_ORDER'
			]);
			expect(rows()).toEqual([
				['Mugs', 'To drink from', 'Kitchen', '7'],
				['Kitchen', 'For the kitchen', '', '2']
			]);
			expect(categories.getAllTranslated).toHaveBeenCalledWith({
				organizationId: 'org-1',
				tenantId: 'tenant-1'
			});
		});

		it('names a parent without a name in the language of the person by another one', async () => {
			const translations = [{ languageCode: 'fr', name: 'Cuisine' }];
			const { rows } = await open(ON, undefined, [{ ...KITCHEN, name: undefined, translations }, MUGS]);
			expect(rows()[0]).toEqual(['Mugs', 'To drink from', 'Cuisine', '7']);
		});

		it('shows the categories of the next organization although the names of their parents cannot be read', async () => {
			const { categories, page, rows, settle, store, toasts } = await open(ON);
			const before = page.smartTableSource;
			categories.getAllTranslated.mockReturnValue(throwError(() => new Error('Not now.')));
			store.selectedOrganization$.next({ id: 'org-2', tenantId: 'tenant-1' });
			await settle();
			expect(page.smartTableSource).not.toBe(before);
			expect(rows()).toEqual([
				['Mugs', 'To drink from', '', '7'],
				['Kitchen', 'For the kitchen', '', '2']
			]);
			expect(toasts.danger).toHaveBeenCalledTimes(1);
		});

		it('keeps the names of the parents when an older read of them ends later', async () => {
			const { categories, rows, settle, store } = await open(ON);
			const late = new Subject<object>();
			categories.getAllTranslated.mockReturnValueOnce(late);
			for (const id of ['org-2', 'org-1']) {
				store.selectedOrganization$.next({ id, tenantId: 'tenant-1' });
				await settle();
			}
			late.next({ items: [], total: 0 });
			await settle();
			expect(rows()[0]).toEqual(['Mugs', 'To drink from', 'Kitchen', '7']);
		});

		it('adds and edits in the dialog with the place, the image and every language', async () => {
			const { dialogs, page, settle, toasts } = await open(ON, 'Mugs');
			void page.onAdd();
			await settle();
			void page.onEdit(MUGS as never);
			await settle();
			expect(dialogs.open.mock.calls).toEqual([
				[
					CategoryFormDialogComponent,
					{ context: { category: null }, closeOnBackdropClick: false, closeOnEsc: false }
				],
				[
					CategoryFormDialogComponent,
					{
						context: { category: expect.objectContaining({ id: 'mugs', parentId: 'kitchen' }) },
						closeOnBackdropClick: false,
						closeOnEsc: false
					}
				]
			]);
			expect(toasts.success).toHaveBeenCalledWith('INVENTORY_PAGE.PRODUCT_CATEGORY_SAVED', { name: 'Mugs' });
		});

		it('is not read again when the dialog is left', async () => {
			const { categories, page, settle, toasts } = await open(ON);
			const before = categories.getAllTranslated.mock.calls.length;
			void page.onAdd();
			await settle();
			expect(categories.getAllTranslated).toHaveBeenCalledTimes(before);
			expect(toasts.success).not.toHaveBeenCalled();
		});
	});
});
