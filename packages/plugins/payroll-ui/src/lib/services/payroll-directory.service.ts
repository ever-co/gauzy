import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { EmployeeKindEnum, ICurrency, IEmployee, IPagination } from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { CurrencyService } from '@gauzy/ui-core/core';
import { PayrollChoice } from '../payroll-ui.types';
import { PayrollScope } from './payroll-context.service';

/** Who can be paid and in which currency: the lists the forms choose from, and the names the lines are shown with. */
@Injectable({ providedIn: 'root' })
export class PayrollDirectoryService {
	private readonly http = inject(HttpClient);
	private readonly currenciesApi = inject(CurrencyService);

	/** The people of the organization, by name. An agent employee is not one of them: the API refuses to pay it. */
	people({ organizationId, tenantId }: PayrollScope): Observable<PayrollChoice[]> {
		return this.http
			.get<IPagination<IEmployee>>(`${API_PREFIX}/employee`, {
				params: toParams({
					kind: EmployeeKindEnum.HUMAN,
					relations: ['user'],
					where: { organizationId, ...(tenantId ? { tenantId } : {}) }
				})
			})
			.pipe(map((page) => toChoices(page?.items ?? [])));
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

function toChoices(employees: IEmployee[]): PayrollChoice[] {
	const named = employees.map((employee) => ({
		value: employee.id,
		label: nameOf(employee) || (employee.user?.email ?? ''),
		email: employee.user?.email
	}));
	const times = new Map<string, number>();
	named.forEach(({ label }) => times.set(label, (times.get(label) ?? 0) + 1));
	return (
		named
			// Two people of one name are told apart by their address.
			.map(({ value, label, email }) => ({
				value,
				label: email && label !== email && times.get(label) > 1 ? `${label} (${email})` : label
			}))
			.sort((a, b) => a.label.localeCompare(b.label))
	);
}

function nameOf({ user, fullName }: IEmployee): string {
	return user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(' ') || fullName || '';
}
