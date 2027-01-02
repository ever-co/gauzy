import { Store } from '@datorama/akita';
import { ISelector } from '../interfaces/selector.interface';

export abstract class SelectorStore<T> extends Store<ISelector<T>> {
	protected constructor(private readonly initialState: ISelector<T>) {
		super(initialState);
	}

	public updateData(data: T[]): void {
		this.update({ data });
	}

	public updateInfiniteList(list: { data: T[]; total: number }): void {
		const { data, total } = list;
		const items = this.getValue().data;
		this.update({
			data: [...new Map([...items, ...data].map((item) => [item['id'], item])).values()],
			total
		});
	}

	/**
	 * Puts entries read again in place of the first `count` of the list, in the server's order. The entry selected stays
	 * even when it was not among them (other entries may have moved it to a later page), and so do the pages after
	 * those read. A list that did not change is left alone, for what is highlighted in it to stay.
	 */
	public updateRead({ data, total }: { data: T[]; total: number }, count: number): void {
		const { data: shown, selected, page, limit } = this.getValue();
		const isRead = new Set(data.map((item) => item['id']));
		const isKept = (item: T, index: number) =>
			!isRead.has(item['id']) && (item['id'] === selected?.['id'] || (page * limit > count && index >= count));
		const items = [...data, ...shown.filter(isKept)];
		const isSame = JSON.stringify(items) === JSON.stringify(shown);
		this.update({ data: isSame ? shown : items, total });
	}

	public updateSelected(selected: T | string): void {
		if (!selected) {
			this.update({ selected: null });
			return;
		}

		if (typeof selected === 'string') {
			selected = this.getValue().data.find((value: any) => selected === value.id);
		}

		this.update({ selected });
	}

	public appendData(selected: T): void {
		if (!selected) {
			return;
		}
		const data = this.getValue().data;
		this.updateData([...new Map([...data, selected].map((item) => [item['id'], item])).values()]);
		this.updateSelected(selected);
	}

	public resetToInitialState(): void {
		this.update(this.initialState);
	}

	public next(): void {
		const current = this.getValue().page;
		this.update({ page: current + 1 });
	}
}
