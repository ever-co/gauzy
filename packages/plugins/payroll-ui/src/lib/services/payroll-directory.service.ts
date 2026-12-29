import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { forkJoin, Observable, of } from 'rxjs';
import { map, switchMap } from 'rxjs/operators';
import { EmployeeKindEnum, ICurrency, IEmployee, IPagination } from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { CurrencyService } from '@gauzy/ui-core/core';
import { PayrollChoice, PayrollPerson } from '../payroll-ui.types';
import { PayrollScope } from './payroll-context.service';

/** Employees read at once: the most the API gives. */
const PEOPLE_PER_PAGE = 100;

/** Who can be paid and in which currency: the lists the forms choose from, and the names the lines are shown with. */
@Injectable({ providedIn: 'root' })
export class PayrollDirectoryService {
	private readonly http = inject(HttpClient);
	private readonly currenciesApi = inject(CurrencyService);

	/**
	 * The people of the organization, by name, with those who left: their last pay is still due, and a paid run keeps
	 * naming them. An agent employee is not one of them: the API refuses to pay it.
	 */
	people(scope: PayrollScope): Observable<PayrollPerson[]> {
		return this.peopleOnPage(scope, 1).pipe(
			switchMap((first) => {
				const pages = Math.ceil((first?.total ?? 0) / PEOPLE_PER_PAGE);
				const others = Array.from({ length: Math.max(pages - 1, 0) }, (_, index) =>
					this.peopleOnPage(scope, index + 2)
				);
				return others.length ? forkJoin([of(first), ...others]) : of([first]);
			}),
			map((pages) => toPeople(pages.flatMap((page) => page?.items ?? [])))
		);
	}

	/** One page of the employees. `GET /employee` would leave out who was deleted or whose account was closed. */
	private peopleOnPage({ organizationId, tenantId }: PayrollScope, page: number): Observable<IPagination<IEmployee>> {
		return this.http.get<IPagination<IEmployee>>(`${API_PREFIX}/employee/pagination`, {
			params: toParams({
				relations: ['user'],
				withDeleted: true,
				where: { organizationId, ...(tenantId ? { tenantId } : {}), kind: EmployeeKindEnum.HUMAN },
				take: PEOPLE_PER_PAGE,
				skip: page
			})
		});
	}

	currencies(): Observable<PayrollChoice[]> {
		this.currenciesApi.find$.next(true);
		return this.currenciesApi.currencies$.pipe(
			map((currencies: ICurrency[]) =>
				currencies.map(({ isoCode, currency }) => ({ value: isoCode, label: `${isoCode} ${currency}` }))
			)
		);
	}
}

function toPeople(employees: IEmployee[]): PayrollPerson[] {
	// Someone added meanwhile moves the others to the next page, so one person can be on two of them.
	const people = Array.from(new Map(employees.map((employee) => [employee.id, employee])).values());
	const named = people.map((employee) => ({
		value: employee.id,
		label: nameOf(employee) || (employee.user?.email ?? ''),
		email: employee.user?.email,
		isDeleted: !!employee.deletedAt
	}));
	const times = new Map<string, number>();
	named.forEach(({ label }) => times.set(label, (times.get(label) ?? 0) + 1));
	return (
		named
			// Without a name and an address there is nothing to call them; the page says that the name is not known.
			.filter(({ label }) => !!label)
			// Two people of one name are told apart by their address.
			.map(({ value, label, email, isDeleted }) => ({
				value,
				label: email && label !== email && times.get(label) > 1 ? `${label} (${email})` : label,
				isDeleted
			}))
			.sort((a, b) => a.label.localeCompare(b.label))
	);
}

function nameOf({ user, fullName }: IEmployee): string {
	return user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(' ') || fullName || '';
}
