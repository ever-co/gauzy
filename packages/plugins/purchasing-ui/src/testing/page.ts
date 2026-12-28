import { Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { NbDialogService } from '@nebular/theme';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { PurchasingApiService } from '../lib/services/purchasing-api.service';
import { PurchasingCatalogService } from '../lib/services/purchasing-catalog.service';
import { storeOf } from './fixtures';

const NAMES = new Map([
	['variant-a', 'Paper A4'],
	['variant-b', 'Paper A3']
]);

/** What the pickers offer in the specs. */
export function catalogOf() {
	return {
		vendors: jest.fn(() =>
			of([
				{ value: 'vendor-1', label: 'Acme Paper', currency: 'USD' },
				{ value: 'vendor-2', label: 'Basel Boxes' }
			])
		),
		warehouses: jest.fn(() => of([{ value: 'warehouse-1', label: 'Main warehouse' }])),
		currencies: jest.fn(() =>
			of([
				{ value: 'EUR', label: 'EUR Euro' },
				{ value: 'USD', label: 'USD US Dollar' }
			])
		),
		variants: jest.fn(() => of([...NAMES].map(([value, label]) => ({ value, label })))),
		variantNames: jest.fn(() => of(NAMES))
	};
}

export interface PageSetup {
	permissions?: PermissionsEnum[];
	api: Record<string, jest.Mock>;
	/** The parameters of the route. */
	params?: Record<string, string>;
	catalog?: ReturnType<typeof catalogOf>;
}

/** Renders a page the way its route does, for a user with the given permissions. */
export function renderPage<T>(page: Type<T>, { permissions = [], api, params = {}, catalog = catalogOf() }: PageSetup) {
	const toastr = { success: jest.fn(), danger: jest.fn() };
	const store = storeOf(permissions);
	const paramMap = new BehaviorSubject(convertToParamMap(params));
	TestBed.configureTestingModule({
		imports: [page as Type<unknown>],
		providers: [
			{ provide: Store, useValue: store },
			{ provide: ToastrService, useValue: toastr },
			{ provide: PurchasingApiService, useValue: api },
			{ provide: PurchasingCatalogService, useValue: catalog },
			{ provide: ActivatedRoute, useValue: { paramMap } }
		]
	});
	const router = TestBed.inject(Router);
	const navigate = jest.spyOn(router, 'navigate').mockResolvedValue(true);
	const navigateByUrl = jest.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
	const closed = new Subject<unknown>();
	const open = jest.spyOn(TestBed.inject(NbDialogService), 'open').mockReturnValue({ onClose: closed } as never);
	const fixture = TestBed.createComponent(page);
	fixture.detectChanges();
	return {
		fixture,
		page: fixture.componentInstance,
		toastr,
		store,
		navigate,
		navigateByUrl,
		open,
		closed,
		catalog,
		paramMap,
		...queries(fixture)
	};
}

/** What an element reads as, with a space between the texts of its parts (two cells of a row). */
function textOf(node: Node | null): string {
	if (!node) {
		return '';
	}
	const parts = node.childNodes.length
		? Array.from(node.childNodes, textOf)
		: [node.nodeType === Node.TEXT_NODE ? node.textContent : ''];
	return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** Finds elements by their `data-test`. */
export function queries(fixture: ComponentFixture<unknown>) {
	const root = fixture.nativeElement as HTMLElement;
	const all = (name: string) => Array.from(root.querySelectorAll<HTMLElement>(`[data-test="${name}"]`));
	const find = (name: string) => all(name)[0] ?? null;
	return {
		all,
		find,
		text: (name: string) => textOf(find(name)),
		click: (name: string) => {
			find(name)?.click();
			fixture.detectChanges();
		},
		type: (name: string, value: string, index = 0) => {
			const field = all(name)[index] as HTMLInputElement;
			field.value = value;
			field.dispatchEvent(new Event('input'));
			field.dispatchEvent(new Event('change'));
			fixture.detectChanges();
		}
	};
}
