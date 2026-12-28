jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { CurrencyService } from '@gauzy/ui-core/core';
import { PayrollChoice } from '../payroll-ui.types';
import { PayrollDirectoryService } from './payroll-directory.service';

describe('PayrollDirectoryService', () => {
	const currencies = { find$: new Subject<boolean>(), currencies$: new BehaviorSubject<unknown[]>([]) };
	const service = () => {
		TestBed.configureTestingModule({ providers: [{ provide: CurrencyService, useValue: currencies }] });
		return TestBed.inject(PayrollDirectoryService);
	};

	it('asks for the people of the organization, not for its agents, and tells two of one name apart', () => {
		let people: PayrollChoice[] = [];
		service()
			.people({ organizationId: 'org-1', tenantId: 'tenant-1' })
			.subscribe((choices) => (people = choices));
		const http = TestBed.inject(HttpTestingController);
		const { request, flush } = bind(http.expectOne(({ url }) => url.endsWith('/employee')));
		const query = decodeURIComponent(request.params.toString());
		expect(query).toContain('kind=human');
		expect(query).toContain('where[organizationId]=org-1');
		expect(query).toContain('where[tenantId]=tenant-1');
		flush({
			items: [
				{ id: 'c', user: { firstName: 'Zoe', lastName: 'Lind', email: 'zoe@example.com' } },
				{ id: 'b', user: { firstName: 'Ada', lastName: 'Keller', email: 'ada.k@example.com' } },
				{ id: 'a', user: { firstName: 'Ada', lastName: 'Keller', email: 'ada@example.com' } },
				{ id: 'd', user: { email: 'noname@example.com' } }
			],
			total: 4
		});
		expect(people).toEqual([
			{ value: 'b', label: 'Ada Keller (ada.k@example.com)' },
			{ value: 'a', label: 'Ada Keller (ada@example.com)' },
			{ value: 'd', label: 'noname@example.com' },
			{ value: 'c', label: 'Zoe Lind' }
		]);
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
