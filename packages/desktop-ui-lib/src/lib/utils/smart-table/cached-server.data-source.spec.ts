import { HttpClient, HttpContext, HttpParams, HttpResponse } from '@angular/common/http';
import { concatMap, filter, firstValueFrom, Observable, of, throwError } from 'rxjs';
import { SKIP_ERROR_NOTIFICATION } from '../../interceptors/skip-error-notification.token';
import { AbstractCacheService } from '../../services/abstract-cache.service';
import { CachedServerDataSource, ICachedServerDataSourceChange } from './cached-server.data-source';

type Row = { id: number; duration?: number };

describe('CachedServerDataSource.refreshQuietly', () => {
	let rows: Row[];
	let get: jest.Mock;
	let cache: { getValue: jest.Mock; setValue: jest.Mock };
	let source: CachedServerDataSource;
	let changes: ICachedServerDataSourceChange[];
	let loading: boolean[];

	const withDuration = async (read: Row[]) => read.map((row) => ({ ...row, duration: 60 }));
	const always = () => true;
	const ids = () => changes.at(-1).elements.map(({ id }: Row) => id);

	/** Another page, sort order or filter, once its rows are shown. */
	async function change(action: () => void): Promise<void> {
		const changed = firstValueFrom(source.onChanged().pipe(filter(({ isQuiet }) => !isQuiet)));
		action();
		await changed;
	}

	beforeEach(async () => {
		rows = Array.from({ length: 12 }, (_, index) => ({ id: index + 1 }));
		get = jest.fn((_url: string, { params }: { params: HttpParams }): Observable<HttpResponse<unknown>> => {
			const take = Number(params.get('take'));
			const first = (Number(params.get('skip')) - 1) * take;
			return of(new HttpResponse({ body: { items: rows.slice(first, first + take), total: rows.length } }));
		});
		cache = { getValue: jest.fn(() => null), setValue: jest.fn() };
		source = new CachedServerDataSource(
			{ get } as unknown as HttpClient,
			{ endPoint: '/tasks' },
			cache as unknown as AbstractCacheService<unknown>
		);
		source.registerOperatorFunction(concatMap(withDuration));
		changes = [];
		loading = [];
		source.onChanged().subscribe((changed) => changes.push(changed));
		source.loading$.subscribe((isLoading) => loading.push(isLoading));
		source.setPaging(1, 5, false);
		await change(() => source.setPage(2));
		changes.length = 0;
		loading.length = 0;
		jest.clearAllMocks();
	});

	it('shows what changed on the page shown, and keeps the page', async () => {
		rows.unshift({ id: 100 });
		await source.refreshQuietly(withDuration, always);

		expect(changes).toHaveLength(1);
		expect(changes[0]).toMatchObject({ action: 'refresh', isQuiet: true, paging: { page: 2, perPage: 5 } });
		expect(ids()).toEqual([5, 6, 7, 8, 9]);
		expect(source.count()).toBe(13);
	});

	it('reads past the cache, which keeps the answer, and shows neither a spinner nor a message', async () => {
		rows.unshift({ id: 100 });
		await source.refreshQuietly(withDuration, always);

		const { context, params }: { context: HttpContext; params: HttpParams } = get.mock.calls[0][1];
		expect(context.get(SKIP_ERROR_NOTIFICATION)).toBe(true);
		expect(cache.getValue).not.toHaveBeenCalled();
		expect(cache.setValue).toHaveBeenCalledWith(expect.anything(), params);
		expect(loading).toEqual([]);
	});

	it('leaves the rows alone when nothing changed', async () => {
		await source.refreshQuietly(withDuration, always);

		expect(get).toHaveBeenCalledTimes(1);
		expect(changes).toEqual([]);
	});

	it('shows what is added to the rows when that alone changed', async () => {
		await source.refreshQuietly(async (read) => read.map((row) => ({ ...row, duration: 90 })), always);

		expect(changes[0].elements[0]).toEqual({ id: 6, duration: 90 });
	});

	it('leaves the rows as they are when the read fails', async () => {
		rows.unshift({ id: 100 });
		get.mockReturnValueOnce(throwError(() => new Error('Request failed')));
		await expect(source.refreshQuietly(withDuration, always)).rejects.toThrow('Request failed');
		await expect(source.refreshQuietly(() => Promise.reject(new Error('No statistics')), always)).rejects.toThrow(
			'No statistics'
		);

		expect(changes).toEqual([]);
		expect(cache.setValue).not.toHaveBeenCalled();
		expect(loading).toEqual([]);
	});

	it('drops the answer when it may not be shown, or another page was asked for since', async () => {
		rows.unshift({ id: 100 });
		await source.refreshQuietly(withDuration, () => false);
		expect(changes).toEqual([]);

		let respond: () => void;
		const refreshed = source.refreshQuietly(
			(read) => new Promise((resolve) => (respond = () => resolve(read))),
			always
		);
		await Promise.resolve();
		await change(() => source.setPage(1));
		respond();
		await refreshed;

		expect(changes).toHaveLength(1);
		expect(ids()).toEqual([100, 1, 2, 3, 4]);
	});
});
