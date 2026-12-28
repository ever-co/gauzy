import { of, throwError } from 'rxjs';
import { IPage } from '../models/admin-console.model';
import { IPageAt, readPageOrLast } from './last-page';

describe('readPageOrLast', () => {
	/** A list of the numbers up to a total, answered fifty at a time. */
	function listOf(total: number) {
		const read = jest.fn((offset: number) => {
			const items = Array.from({ length: total }, (_, index) => index + 1).slice(offset, offset + 50);
			return of<IPage<number>>({ items, total });
		});
		const moved = jest.fn();
		const pageAt = (offset: number) => {
			let page: IPageAt<number> | undefined;
			readPageOrLast(read, offset, 50, moved).subscribe((answer) => (page = answer));
			return page;
		};
		return { read, moved, pageAt };
	}

	it('answers a page that has rows, with one request', () => {
		const { read, moved, pageAt } = listOf(120);
		const page = pageAt(100);
		expect(page?.items).toHaveLength(20);
		expect(page?.offset).toBe(100);
		expect(read).toHaveBeenCalledTimes(1);
		expect(moved).not.toHaveBeenCalled();
	});

	it.each([
		[60, 50, 10],
		[50, 0, 50],
		[1, 0, 1]
	])('answers the last page of a list that became %i rows long', (total, offset, rows) => {
		const { read, moved, pageAt } = listOf(total);
		const page = pageAt(150);
		expect(page?.items).toHaveLength(rows);
		expect(page?.offset).toBe(offset);
		expect(read.mock.calls).toEqual([[150], [offset]]);
		expect(moved).toHaveBeenCalledWith(offset);
	});

	it('goes further back when the list shrinks again while its last page is read', () => {
		const totals = [51, 49, 49];
		const read = jest.fn((offset: number) => {
			const total = totals.shift() ?? 0;
			const items = Array.from({ length: Math.max(0, Math.min(50, total - offset)) }, (_, index) => index);
			return of<IPage<number>>({ items, total });
		});
		const moved = jest.fn();
		let page: IPageAt<number> | undefined;
		readPageOrLast(read, 100, 50, moved).subscribe((answer) => (page = answer));
		expect(read.mock.calls).toEqual([[100], [50], [0]]);
		expect([page?.items.length, page?.offset]).toEqual([49, 0]);
		expect(moved.mock.calls).toEqual([[0]]);
	});

	it('ends at the start when the API counts rows it does not answer', () => {
		const read = jest.fn(() => of<IPage<number>>({ items: [], total: 500 }));
		readPageOrLast(read, 100, 50, jest.fn()).subscribe();
		expect(read.mock.calls).toEqual([[100], [50], [0]]);
	});

	it('goes back to the start of a list with nothing left, and asks no second time', () => {
		const { read, moved, pageAt } = listOf(0);
		expect(pageAt(50)).toEqual({ items: [], total: 0, offset: 0 });
		expect(read).toHaveBeenCalledTimes(1);
		expect(moved).toHaveBeenCalledWith(0);
	});

	it('takes an empty list for what it is, and passes an error on', () => {
		const { read, moved, pageAt } = listOf(0);
		expect(pageAt(0)).toEqual({ items: [], total: 0, offset: 0 });
		expect(read).toHaveBeenCalledTimes(1);
		expect(moved).not.toHaveBeenCalled();

		const told = jest.fn();
		readPageOrLast(() => throwError(() => 'refused'), 50, 50, moved).subscribe({ error: told });
		expect(told).toHaveBeenCalledWith('refused');
	});
});
