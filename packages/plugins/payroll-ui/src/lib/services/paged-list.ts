import { DestroyRef, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, Observable, Subject } from 'rxjs';
import { catchError, switchMap, tap } from 'rxjs/operators';
import { IPagination } from '@gauzy/contracts';
import { PAYROLL_PAGE_SIZE } from '../payroll-ui.constants';
import { PayrollView, viewOfLoadError } from '../payroll-ui.helpers';

/** One page of a filtered list, and what the page shows while it loads or when it cannot. Pages count from 1. */
export class PagedList<Row, Filter extends object> {
	readonly view = signal<PayrollView>('loading');
	readonly rows = signal<Row[]>([]);
	readonly total = signal(0);
	readonly page = signal(1);
	readonly filter: ReturnType<typeof signal<Filter>>;

	private readonly request$ = new Subject<void>();

	constructor(
		load: (filter: Filter, page: number) => Observable<IPagination<Row>>,
		private readonly noFilter: Filter,
		destroyRef: DestroyRef
	) {
		this.filter = signal(noFilter);
		this.request$
			.pipe(
				tap(() => this.view.set('loading')),
				// The answer to an older filter or page never lands on a newer one.
				switchMap(() =>
					load(this.filter(), this.page()).pipe(
						catchError((error: unknown) => {
							this.view.set(viewOfLoadError(error));
							return EMPTY;
						})
					)
				),
				takeUntilDestroyed(destroyRef)
			)
			.subscribe(({ items, total }) => {
				if (!items.length && total > 0 && this.page() > 1) {
					// Fewer rows are left than when this page was opened: show the last page there is.
					this.goTo(Math.min(this.page() - 1, Math.ceil(total / PAYROLL_PAGE_SIZE)));
					return;
				}
				this.rows.set(items);
				this.total.set(total);
				this.view.set('ready');
			});
	}

	reload(): void {
		this.request$.next();
	}

	/** Narrows the list and goes back to its first page. */
	narrow(change: Partial<Filter>): void {
		this.filter.set({ ...this.filter(), ...change });
		this.goTo(1);
	}

	/** Drops every filter: another organization, or the user asked for the whole list. */
	reset(): void {
		this.filter.set(this.noFilter);
		this.goTo(1);
	}

	goTo(page: number): void {
		this.page.set(page);
		this.reload();
	}

	/** Whether the user narrowed the list, so an empty one says that nothing matches rather than that nothing exists. */
	isNarrowed(): boolean {
		return Object.values(this.filter()).some((value) => value !== undefined && value !== null && value !== '');
	}
}
