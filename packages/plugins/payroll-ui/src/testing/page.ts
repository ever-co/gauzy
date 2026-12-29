import { Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { NbDialogService } from '@nebular/theme';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { PayrollDirectoryService } from '../lib/services/payroll-directory.service';
import { PayrollRunApiService } from '../lib/services/payroll-run-api.service';
import { storeOf } from './fixtures';

/** What the pickers offer in the specs. */
export function directoryOf() {
	return {
		people: jest.fn(() =>
			of([
				{ value: 'employee-ada', label: 'Ada Keller' },
				{ value: 'employee-bruno', label: 'Bruno Costa' }
			])
		),
		currencies: jest.fn(() =>
			of([
				{ value: 'EUR', label: 'EUR Euro' },
				{ value: 'USD', label: 'USD US Dollar' }
			])
		)
	};
}

export interface PageSetup {
	permissions?: PermissionsEnum[];
	/** What the API answers; without it the page talks to the real service, for `HttpTestingController`. */
	api?: Record<string, jest.Mock>;
	/** The parameters of the route. */
	params?: Record<string, string>;
	directory?: Record<keyof ReturnType<typeof directoryOf>, jest.Mock>;
}

/** Renders a page the way its route does, for a user with the given permissions. */
export function renderPage<T>(
	page: Type<T>,
	{ permissions = [], api, params = {}, directory = directoryOf() }: PageSetup
) {
	const toastr = { success: jest.fn(), danger: jest.fn() };
	const store = storeOf(permissions);
	const paramMap = new BehaviorSubject(convertToParamMap(params));
	TestBed.configureTestingModule({
		imports: [page as Type<unknown>],
		providers: [
			{ provide: Store, useValue: store },
			{ provide: ToastrService, useValue: toastr },
			...(api ? [{ provide: PayrollRunApiService, useValue: api }] : []),
			{ provide: PayrollDirectoryService, useValue: directory },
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
		directory,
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
		/** The names of the elements whose `data-test` starts with a prefix, in their order on the page. */
		named: (prefix: string) =>
			Array.from(root.querySelectorAll<HTMLElement>(`[data-test^="${prefix}"]`)).map(
				(element) => element.dataset['test']
			),
		text: (name: string) => textOf(find(name)),
		click: (name: string, index = 0) => {
			all(name)[index]?.click();
			fixture.detectChanges();
		},
		type: (name: string, value: string) => {
			const field = find(name) as HTMLInputElement;
			field.value = value;
			field.dispatchEvent(new Event('input'));
			field.dispatchEvent(new Event('change'));
			fixture.detectChanges();
		}
	};
}
