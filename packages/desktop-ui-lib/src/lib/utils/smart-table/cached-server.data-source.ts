import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { isNotEmpty, toParams } from '@gauzy/ui-core/common';
import { DataSourceChangeEvent, IFilterConfig, LocalDataSource } from 'angular2-smart-table';
import { BehaviorSubject, firstValueFrom, Observable, shareReplay } from 'rxjs';
import { catchError, map, tap } from 'rxjs/operators';
import { SKIP_ERROR_NOTIFICATION } from '../../interceptors/skip-error-notification.token';
import { AbstractCacheService } from '../../services/abstract-cache.service';
import { ServerSourceConf } from './server-source.conf';

/** A change of the rows shown. `isQuiet`: they were read again in the background, for the same page. */
export interface ICachedServerDataSourceChange extends DataSourceChangeEvent {
	isQuiet?: boolean;
}

export class CachedServerDataSource extends LocalDataSource {
	protected conf: ServerSourceConf;
	protected lastRequestCount: number = 0;
	protected operatorFunctions: any[] = [];
	protected _loading$ = new BehaviorSubject<boolean>(false);
	/** Counts the reads the table asked for: another page, sort order or filter. */
	private _readCount = 0;
	/** The rows shown, with what the operator functions made of them. */
	private _shownRows: any[] = [];

	constructor(
		protected http: HttpClient,
		conf: ServerSourceConf | {} = {},
		readonly cacheService?: AbstractCacheService<any>
	) {
		super();
		this.conf = new ServerSourceConf(conf);
		if (!this.conf.endPoint) {
			throw new Error('At least endPoint must be specified as a configuration of the server data source.');
		}
	}

	override count(): number {
		return this.lastRequestCount;
	}

	getData(): any[] {
		return this.data;
	}

	override getElements(): Promise<any> {
		this._readCount++;
		return firstValueFrom(
			this.operatorFunctions
				.reduce(
					(obs, operatorFn) => obs.pipe(operatorFn),
					this.requestElements().pipe(
						map((res) => {
							this.lastRequestCount = this.extractTotalFromResponse(res);
							this.data = this.extractDataFromResponse(res);
							return this.data;
						})
					)
				)
				.pipe(
					tap((rows: any[]) => (this._shownRows = rows)),
					tap(() => this.conf.finalize?.()),
					tap(() => this._loading$.next(false)),
					catchError((error) => {
						this.conf.finalize?.();
						this._loading$.next(false);
						throw new Error(error);
					})
				)
		);
	}

	/**
	 * Reads the page shown again, past the cache and without `loading$`, and shows the answer when anything in it
	 * changed: the source then emits a `refresh` with `isQuiet`. The answer is dropped when the table asked for other
	 * rows since, or `mayShow` refuses it. A read that fails rejects, shows no message and leaves the rows as they are.
	 *
	 * @param complete adds to the rows what the operator functions add to them
	 * @param mayShow asked once the server has answered
	 */
	public async refreshQuietly(complete: (rows: any[]) => Promise<any[]>, mayShow: () => boolean): Promise<void> {
		const readCount = this._readCount;
		const params = this.createRequestParams();
		const elements$ = this.http
			.get(this.conf.endPoint, {
				params,
				observe: 'response',
				context: new HttpContext().set(SKIP_ERROR_NOTIFICATION, true)
			})
			.pipe(shareReplay(1));
		const response = await firstValueFrom(elements$);
		const data = this.extractDataFromResponse(response);
		const rows = await complete(data);
		if (readCount !== this._readCount || !mayShow()) {
			return;
		}
		this.cacheService?.setValue(elements$, params);
		const total = this.extractTotalFromResponse(response);
		if (total === this.lastRequestCount && JSON.stringify(rows) === JSON.stringify(this._shownRows)) {
			return;
		}
		this.lastRequestCount = total;
		this.data = data;
		this._shownRows = rows;
		const change: ICachedServerDataSourceChange = {
			action: 'refresh',
			isQuiet: true,
			elements: rows,
			paging: this.getPaging(),
			filter: this.getFilter(),
			sort: this.getSort()
		};
		this.onChangedSource.next(change);
	}

	override onChanged(): Observable<ICachedServerDataSourceChange> {
		return super.onChanged();
	}

	/**
	 * Extracts array of data from server response
	 * @param res
	 * @returns {any}
	 */
	protected extractDataFromResponse(res: any): Array<any> {
		const rawData = res.body;
		let data = !!this.conf.dataKey ? rawData[this.conf.dataKey] : rawData;
		try {
			if (data instanceof Array) {
				return this.conf.resultMap ? data.map(this.conf.resultMap).filter(Boolean) : data;
			}
			throw new Error(
				`Data must be an array. Please check that data extracted from the server response by the key '${this.conf.dataKey}' exists and is array.`
			);
		} catch (error) {
			console.log(`Failed to extract data from response: ${error}`);
			return data;
		}
	}

	/**
	 * Extracts total rows count from the server response
	 * Looks for the count in the headers first, then in the response body
	 * @param res
	 * @returns {any}
	 */
	protected extractTotalFromResponse(res: any): number {
		if (res.headers.has(this.conf.totalKey)) {
			return +res.headers.get(this.conf.totalKey);
		} else {
			const rawData = res.body;
			return rawData[this.conf.totalKey] || 0;
		}
	}

	protected requestElements(): Observable<any> {
		this._loading$.next(true);
		const httpParams = this.createRequestParams();
		return this.cacheService
			? this.cachedRequestElements(httpParams)
			: this.http.get(this.conf.endPoint, { params: httpParams, observe: 'response' });
	}

	protected cachedRequestElements(params: HttpParams): Observable<any> {
		let elements$ = this.cacheService.getValue(params);

		if (!elements$) {
			// Fetch elements
			elements$ = this.http.get(this.conf.endPoint, { params, observe: 'response' }).pipe(shareReplay(1));
			// Set elements in the cache
			this.cacheService.setValue(elements$, params);
		}
		// Return elements
		return elements$;
	}

	protected createRequestParams(): HttpParams {
		const requestParams = {
			...(this.conf.where ? { where: this.conf.where } : {}),
			...(this.conf.join ? { join: this.conf.join } : {}),
			...(this.conf.relations ? { relations: this.conf.relations } : {}),
			...(this.conf.withDeleted ? { withDeleted: this.conf.withDeleted } : {}),
			...(isNotEmpty(this.conf.select) ? { select: this.conf.select } : {}),
			...this.addSortRequestParams(),
			...this.addFilterRequestParams(),
			...this.addPagerRequestParams()
		};
		return toParams(requestParams);
	}

	protected addSortRequestParams() {
		if (this.sortConf) {
			const orders: any = {};
			this.sortConf.forEach((fieldConf) => {
				orders[fieldConf.field] = fieldConf.direction.toUpperCase();
			});
			return {
				[this.conf.sortDirKey]: orders
			};
		} else {
			return {};
		}
	}

	/**
	 * Add additional smart datatables filters to the request parameters.
	 *
	 * @returns {Object} The constructed filter object for request parameters.
	 */
	protected addFilterRequestParams(): any {
		// Check if filter configuration is defined
		if (!this.filterConf) {
			// If not defined, return an empty object
			return {};
		}

		// Initialize an object to store filter values
		const filters: any = {};

		// Iterate over each filter configuration
		this.filterConf.forEach(({ field, search }: IFilterConfig) => {
			// Check if search value is truthy, and add it to filters
			if (search) {
				filters[field] = search;
			}
		});

		// Construct and return the final filter object with the specified key
		return {
			[this.conf.filterFieldKey]: filters
		};
	}

	protected addPagerRequestParams() {
		try {
			if (this.pagingConf) {
				if (typeof this.pagingConf['page'] === 'number' && typeof this.pagingConf['perPage'] === 'number') {
					return {
						[this.conf.pagerPageKey]: this.pagingConf['page'],
						[this.conf.pagerLimitKey]: this.pagingConf['perPage']
					};
				}
				return {};
			} else {
				return {};
			}
		} catch (error) {
			console.log('Error while retrieving pagination configuration', error);
			return {};
		}
	}

	public registerOperatorFunction(operatorFunction: any) {
		this.operatorFunctions.push(operatorFunction);
	}

	public get loading$(): Observable<boolean> {
		return this._loading$.asObservable();
	}
}
