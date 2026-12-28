import { computed, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { Observable, Subscription, tap } from 'rxjs';
import { ID, IPagination } from '@gauzy/contracts';
import { ICaseListQuery, IOrderBrief } from '../models/returns.model';
import { RETURNS_PAGE_SIZE } from '../returns-ui.constants';
import { ReturnsAccessService } from '../services/returns-access.service';
import { ReturnsLookupService } from '../services/returns-lookup.service';
import { pageRead } from './page-read';

/** A list of returns, claims or exchanges: one page at a time, of one state or of all, with the orders they are for. */
export interface ICaseList<T> {
	readonly pageSize: number;
	readonly read: ReturnType<typeof pageRead<IPagination<T>>>;
	/** The state the list is narrowed to; empty for all of them. */
	readonly status: () => string;
	readonly offset: () => number;
	/** What the orders column shows; empty while they are read, and for a person who may not see orders. */
	order(id: ID | null | undefined): IOrderBrief | null;
	load(): void;
	filter(status: string): void;
	goTo(offset: number): void;
}

/**
 * The state behind a list page, for the component it is created in. The list is read when the page opens and again
 * whenever another organization is selected.
 */
export function caseList<T extends { orderId?: ID | null }>(
	ask: (query: ICaseListQuery) => Observable<IPagination<T>>
): ICaseList<T> {
	const access = inject(ReturnsAccessService);
	const lookup = inject(ReturnsLookupService);
	const read = pageRead<IPagination<T>>();
	const status = signal('');
	const offset = signal(0);
	const orders = signal<ReadonlyMap<ID, IOrderBrief>>(new Map());
	const lastOffset = computed(() => {
		const total = read.answer()?.total ?? 0;
		return Math.max(0, Math.ceil(total / RETURNS_PAGE_SIZE) - 1) * RETURNS_PAGE_SIZE;
	});
	/** The question the rows on screen are the answer to. */
	let shown = '';
	let ordersRequest: Subscription | undefined;
	inject(DestroyRef).onDestroy(() => ordersRequest?.unsubscribe());

	const load = (): void => {
		const query = { status: status(), skip: offset(), take: RETURNS_PAGE_SIZE };
		const asked = JSON.stringify(query);
		const answer = ask(query).pipe(
			tap({
				error: () => {
					// Rows of another state or page do not stay under the ones that were asked for.
					if (asked !== shown) read.answer.set(null);
				}
			})
		);
		read.start(answer, (page) => {
			shown = asked;
			// The last page may have emptied since it was counted.
			if (!page.items.length && offset() > lastOffset()) {
				goTo(lastOffset());
				return;
			}
			ordersRequest?.unsubscribe();
			ordersRequest = lookup
				.orders(page.items.map((item) => item.orderId))
				.subscribe((found) => orders.set(found));
		});
	};
	const goTo = (next: number): void => {
		offset.set(next);
		load();
	};

	effect(() => {
		if (!access.organizationId()) return;
		untracked(() => {
			read.clear();
			orders.set(new Map());
			goTo(0);
		});
	});

	return {
		pageSize: RETURNS_PAGE_SIZE,
		read,
		status,
		offset,
		order: (id) => (id ? (orders().get(id) ?? null) : null),
		load,
		filter: (next) => {
			status.set(next);
			goTo(0);
		},
		goTo
	};
}
