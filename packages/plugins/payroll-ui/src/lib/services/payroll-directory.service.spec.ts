jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { CurrencyService } from '@gauzy/ui-core/core';
import { PayrollChoice, PayrollPerson } from '../payroll-ui.types';
import { PayrollDirectoryService } from './payroll-directory.service';

describe('PayrollDirectoryService', () => {
	const currencies = { find$: new Subject<boolean>(), currencies$: new BehaviorSubject<unknown[]>([]) };
	const service = () => {
		TestBed.configureTestingModule({ providers: [{ provide: CurrencyService, useValue: currencies }] });
		return TestBed.inject(PayrollDirectoryService);
	};

	it('asks for the people of the organization, not for its agents, and tells two of one name apart', () => {
		let people: PayrollPerson[] = [];
		service()
			.people({ organizationId: 'org-1', tenantId: 'tenant-1' })
			.subscribe((choices) => (people = choices));
		const http = TestBed.inject(HttpTestingController);
		const { request, flush } = bind(http.expectOne(({ url }) => url.endsWith('/employee/pagination')));
		const query = decodeURIComponent(request.params.toString());
		expect(query).toContain('where[kind]=human');
		expect(query).toContain('where[organizationId]=org-1');
		expect(query).toContain('where[tenantId]=tenant-1');
		flush({
			items: [
				{ id: 'c', user: { firstName: 'Zoe', lastName: 'Lind', email: 'zoe@example.com' } },
				{ id: 'b', user: { firstName: 'Ada', lastName: 'Keller', email: 'ada.k@example.com' } },
				{ id: 'a', user: { firstName: 'Ada', lastName: 'Keller', email: 'ada@example.com' } },
				{ id: 'd', user: { email: 'noname@example.com' }, deletedAt: '2026-11-30T00:00:00.000Z' },
				{ id: 'e', user: null, deletedAt: '2026-11-30T00:00:00.000Z' }
			],
			total: 5
		});
		expect(people).toEqual([
			{ value: 'b', label: 'Ada Keller (ada.k@example.com)', isDeleted: false },
			{ value: 'a', label: 'Ada Keller (ada@example.com)', isDeleted: false },
			{ value: 'd', label: 'noname@example.com', isDeleted: true },
			{ value: 'c', label: 'Zoe Lind', isDeleted: false }
		]);
	});

	it('reads everyone, page by page, also who left', () => {
		let people: PayrollPerson[] | undefined;
		service()
			.people({ organizationId: 'org-1', tenantId: 'tenant-1' })
			.subscribe((all) => (people = all));
		const http = TestBed.inject(HttpTestingController);
		const pageOf = (page: number) =>
			http.expectOne(({ url, params }) => {
				const query = decodeURIComponent(params.toString());
				return (
					url.endsWith('/employee/pagination') &&
					['withDeleted=true', 'take=100', `skip=${page}`].every((part) => query.split('&').includes(part))
				);
			});
		const rows = (from: number, to: number) =>
			Array.from({ length: to - from + 1 }, (_, index) => ({
				id: `e${from + index}`,
				user: { firstName: `P${from + index}` }
			}));
		pageOf(1).flush({ items: rows(1, 100), total: 201 });
		expect(people).toBeUndefined();
		// The last one of the first page is on the second one too: someone was added in between.
		pageOf(2).flush({ items: rows(100, 199), total: 202 });
		pageOf(3).flush({ items: rows(200, 201), total: 202 });
		expect(people?.length).toBe(201);
		http.verify();
	});

	it('offers the currencies of the app', () => {
		let choices: PayrollChoice[] = [];
		service()
			.currencies()
			.subscribe((offered) => (choices = offered));
		currencies.currencies$.next([{ isoCode: 'EUR', currency: 'Euro' }]);
		expect(choices).toEqual([{ value: 'EUR', label: 'EUR Euro' }]);
	});
});

function bind(sent: ReturnType<HttpTestingController['expectOne']>) {
	return { request: sent.request, flush: (body: object) => sent.flush(body) };
}
