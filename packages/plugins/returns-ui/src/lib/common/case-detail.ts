import { computed, effect, inject, Signal, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { map, Observable } from 'rxjs';
import { ID } from '@gauzy/contracts';
import { IOrderBrief, IOrderItem } from '../models/returns.model';
import { ReturnsAccessService } from '../services/returns-access.service';
import { ReturnsLookupService } from '../services/returns-lookup.service';
import { PageRead, pageRead } from './page-read';

interface ICase {
	id: ID;
	orderId?: ID | null;
	lines?: { orderLineId?: ID | null; variantId?: ID | null }[];
}

/** The page of one return, claim or exchange: the record its address names, and the order it is for. */
export interface ICaseDetail<T> {
	readonly read: PageRead<T>;
	/** The order, when the person may see orders. */
	readonly order: Signal<IOrderBrief | null>;
	/** What the last change did, until the next one. */
	readonly outcomeKey: Signal<string | null>;
	load(): void;
	/** Says what a change did and reads the record again. */
	finish(outcomeKey: string): void;
	/** The record as the page shows it, or as it last did when a later read was refused under an open dialog. */
	seen(): T;
	/** The name of a line's item: from the order, else the reference of its product variant. */
	item(line: { orderLineId?: ID | null; variantId?: ID | null }): IOrderItem | null;
}

/** The state behind a detail page, for the component it is created in; another address or organization starts afresh. */
export function caseDetail<T extends ICase>(ask: (id: ID) => Observable<T>, onReset?: () => void): ICaseDetail<T> {
	const access = inject(ReturnsAccessService);
	const lookup = inject(ReturnsLookupService);
	const id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((params) => params.get('id') as ID)));
	const read = pageRead<T>();
	const orderRead = pageRead<IOrderBrief | null>();
	const variantRead = pageRead<ReadonlyMap<ID, string>>();
	const outcomeKey = signal<string | null>(null);
	let last: T;

	const itemOnOrder = (line: { orderLineId?: ID | null; variantId?: ID | null }): IOrderItem | undefined => {
		const items = orderRead.answer()?.items;
		return items?.get(line.orderLineId ?? '') ?? items?.get(line.variantId ?? '');
	};
	/** Goods sent out in place of others are not on the order: they are looked up by their variant. */
	const readVariants = (record: T): void => {
		const unnamed = (record.lines ?? []).filter((line) => line.variantId && !itemOnOrder(line));
		const variants = unnamed.map((line) => line.variantId as ID);
		if (variants.every((variant) => variantRead.answer()?.has(variant))) return;
		variantRead.start(lookup.variants(variants));
	};
	const load = (): void => {
		read.start(ask(id() as ID), (record) => {
			last = record;
			if (orderRead.answer()?.id === record.orderId) readVariants(record);
			else orderRead.start(lookup.order(record.orderId), () => readVariants(record));
		});
	};

	effect(() => {
		if (!id() || !access.organizationId()) return;
		untracked(() => {
			[read, orderRead, variantRead].forEach((one) => one.clear());
			outcomeKey.set(null);
			onReset?.();
			load();
		});
	});

	return {
		read,
		order: computed(() => orderRead.answer()),
		outcomeKey,
		load,
		finish: (key) => {
			outcomeKey.set(key);
			load();
		},
		seen: () => read.answer() ?? last,
		item: (line) => {
			const named = itemOnOrder(line);
			const reference = variantRead.answer()?.get(line.variantId ?? '');
			return named ?? (reference ? { title: reference } : null);
		}
	};
}
