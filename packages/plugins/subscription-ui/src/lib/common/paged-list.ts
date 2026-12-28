import { computed, effect, inject, signal, untracked } from '@angular/core';
import { Observable } from 'rxjs';
import { IPagination } from '@gauzy/contracts';
import { PAGE_SIZE } from '../subscription-ui.constants';
import { SubscriptionAccessService } from '../services/subscription-access.service';
import { PageRead, pageRead } from './page-read';

/** Which rows a list asks for. */
export interface IPageOf {
	skip: number;
	take: number;
}

/** A list the API answers a page at a time. */
export interface IPagedList<T> {
	readonly pageSize: number;
	readonly read: PageRead<IPagination<T>>;
	readonly offset: () => number;
	load(): void;
	/** Reads the first page again, after what the list is narrowed to has changed. */
	restart(): void;
	goTo(offset: number): void;
}

/**
 * The state behind a list, for the component it is created in. The list is read when the page opens and again whenever
 * another organization is selected; `onReset` then forgets what belonged to the one before.
 */
export function pagedList<T>(
	ask: (page: IPageOf) => Observable<IPagination<T>>,
	hooks: { onAnswer?: (items: T[]) => void; onReset?: () => void } = {}
): IPagedList<T> {
	const access = inject(SubscriptionAccessService);
	const read = pageRead<IPagination<T>>();
	/** Where the rows on screen begin; it moves with them, so a page that cannot be read leaves both as they are. */
	const offset = signal(0);
	/** Where the page begins that was asked for last. */
	let asked = 0;
	const lastOffset = computed(() => {
		const total = read.answer()?.total ?? 0;
		return Math.max(0, Math.ceil(total / PAGE_SIZE) - 1) * PAGE_SIZE;
	});

	const load = (): void => {
		read.start(ask({ skip: asked, take: PAGE_SIZE }), (page) => {
			offset.set(asked);
			// The last page may have emptied since it was counted.
			if (!page.items.length && asked > lastOffset()) goTo(lastOffset());
			else hooks.onAnswer?.(page.items);
		});
	};
	const goTo = (next: number): void => {
		asked = next;
		load();
	};

	effect(() => {
		if (!access.organizationId()) return;
		untracked(() => {
			read.clear();
			hooks.onReset?.();
			goTo(0);
		});
	});

	return { pageSize: PAGE_SIZE, read, offset, load, restart: () => goTo(0), goTo };
}
