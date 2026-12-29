import { DestroyRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { refusal } from '../../testing/fixtures';
import { PagedList } from './paged-list';

type Page = { items: string[]; total: number };

describe('PagedList', () => {
	const listOf = (load: jest.Mock) => new PagedList<string, { text?: string }>(load, {}, TestBed.inject(DestroyRef));

	it('keeps the answer to an older filter from landing on a newer one', () => {
		const answers = [new Subject<Page>(), new Subject<Page>()];
		let asked = 0;
		const list = listOf(jest.fn(() => answers[asked++]));
		list.narrow({ text: 'a' });
		list.narrow({ text: 'ab' });
		answers[1].next({ items: ['new'], total: 1 });
		answers[0].next({ items: ['old'], total: 1 });
		expect(list.rows()).toEqual(['new']);
		expect(list.view()).toBe('ready');
	});

	it('goes back to a page that is left when the opened one is gone', () => {
		const load = jest.fn((_filter: unknown, page: number) =>
			of(page > 2 ? { items: [], total: 30 } : { items: [`page ${page}`], total: 30 })
		);
		const list = listOf(load);
		list.goTo(5);
		expect(list.page()).toBe(2);
		expect(list.rows()).toEqual(['page 2']);
	});

	it('goes on after an answer that failed', () => {
		const load = jest.fn((): unknown => throwError(() => refusal(403)));
		const list = listOf(load);
		list.reload();
		expect(list.view()).toBe('forbidden');
		load.mockReturnValue(of({ items: ['row'], total: 1 }));
		list.reload();
		expect(list.view()).toBe('ready');
		expect(list.rows()).toEqual(['row']);
	});

	it('knows a narrowed list from an empty one', () => {
		const list = listOf(jest.fn(() => of({ items: [], total: 0 })));
		expect(list.isNarrowed()).toBe(false);
		list.narrow({ text: 'a' });
		expect(list.isNarrowed()).toBe(true);
		list.reset();
		expect(list.isNarrowed()).toBe(false);
	});
});
