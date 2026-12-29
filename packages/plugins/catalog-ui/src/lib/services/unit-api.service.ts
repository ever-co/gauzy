import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';
import { ID, IPagination, IUnit } from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { ICatalogScope, IUnitChange, IUnitCreate, IUnitFamily } from '../models/catalog.model';

/** The units of measure of an organization and the families they belong to. */
@Injectable({ providedIn: 'root' })
export class UnitApiService {
	private readonly http = inject(HttpClient);

	families(scope: ICatalogScope): Observable<IUnitFamily[]> {
		return this.http
			.get<IPagination<IUnitFamily>>(`${API_PREFIX}/unit-categories`, { params: toParams({ where: scope }) })
			.pipe(map(({ items }) => items));
	}

	units(scope: ICatalogScope): Observable<IUnit[]> {
		return this.http
			.get<IPagination<IUnit>>(`${API_PREFIX}/units`, { params: toParams({ where: scope }) })
			.pipe(map(({ items }) => items));
	}

	create(scope: ICatalogScope, unit: IUnitCreate): Observable<IUnit> {
		return this.http.post<IUnit>(`${API_PREFIX}/units`, { ...scope, ...unit });
	}

	update(id: ID, change: IUnitChange): Observable<IUnit> {
		return this.http.put<IUnit>(`${API_PREFIX}/units/${id}`, change);
	}

	/** The API keeps the unit and takes it out of use. */
	archive(id: ID): Observable<unknown> {
		return this.http.delete(`${API_PREFIX}/units/${id}`);
	}
}
