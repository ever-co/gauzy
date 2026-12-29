import { computed, DestroyRef, effect, inject, Signal, signal, untracked } from '@angular/core';
import { catchError, of, Subscription } from 'rxjs';
import { ID, IPagination } from '@gauzy/contracts';
import { IOrderReturn, IReturnReason } from '../models/returns.model';
import { ReturnsAccessService } from '../services/returns-access.service';
import { ReturnsApiService } from '../services/returns-api.service';

/** The names of the organization's return reasons, for the component it is called in; empty until they are read. */
export function reasonLabels(): Signal<ReadonlyMap<ID, string>> {
	const access = inject(ReturnsAccessService);
	const api = inject(ReturnsApiService);
	const labels = signal<ReadonlyMap<ID, string>>(new Map());
	let request: Subscription | undefined;
	inject(DestroyRef).onDestroy(() => request?.unsubscribe());

	effect(() => {
		if (!access.organizationId()) return;
		untracked(() => {
			request?.unsubscribe();
			request = api
				.reasons()
				// A list without the names of its reasons is still a list.
				.pipe(catchError(() => of<IPagination<IReturnReason>>({ items: [], total: 0 })))
				.subscribe(({ items }) => labels.set(new Map(items.map(({ id, label }) => [id, label]))));
		});
	});
	return computed(() => labels());
}

/** Why the goods come back: the reasons of the return and of its lines, else what was written on it. */
export function reasonsOf(record: IOrderReturn, labels: ReadonlyMap<ID, string>): string {
	const ids = [record.reasonId, ...(record.lines ?? []).map((line) => line.reasonId)];
	const named = ids.map((id) => (id ? labels.get(id) : null)).filter(Boolean);
	return named.length ? [...new Set(named)].join(', ') : record.reason || '–';
}
