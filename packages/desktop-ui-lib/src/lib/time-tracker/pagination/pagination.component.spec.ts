import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { LocalDataSource } from 'angular2-smart-table';
import { PaginationComponent } from './pagination.component';

describe('PaginationComponent', () => {
	let fixture: ComponentFixture<PaginationComponent>;
	let source: LocalDataSource;

	beforeEach(async () => {
		TestBed.configureTestingModule({ imports: [PaginationComponent] });
		TestBed.inject(TranslateService).setTranslation('en', {
			PAGINATION: {
				LABEL: 'Pages',
				FIRST: 'First page',
				PREVIOUS: 'Previous page',
				NEXT: 'Next page',
				LAST: 'Last page',
				PAGE: 'Page {{ page }}',
				PER_PAGE: 'Items per page',
				RANGE: '{{ start }} - {{ end }} of {{ total }}',
				ITEMS: 'Items'
			}
		});
		TestBed.inject(TranslateService).use('en');
		source = new LocalDataSource(Array.from({ length: 23 }, (_, id) => ({ id })));
		source.setPaging(1, 10, false);
		fixture = TestBed.createComponent(PaginationComponent);
		fixture.componentRef.setInput('source', source);
		fixture.detectChanges();
		source.refresh();
		await settle();
	});

	async function settle(): Promise<void> {
		await new Promise((resolve) => setTimeout(resolve));
		fixture.detectChanges();
	}

	const pager = (): HTMLElement => fixture.nativeElement.querySelector('nav');
	const control = (label: string) => pager().querySelector<HTMLElement>(`li [aria-label="${label}"]`);
	const current = () => pager().querySelector('[aria-current="page"]').getAttribute('aria-label');

	it('is read out: the pager, its pages, the one shown, and the number of items on a page', () => {
		expect(pager().getAttribute('aria-label')).toBe('Pages');
		expect(
			Array.from(pager().querySelectorAll('li [aria-label]')).map((element) => element.getAttribute('aria-label'))
		).toEqual(['First page', 'Previous page', 'Page 1', 'Page 2', 'Page 3', 'Next page', 'Last page']);
		expect(current()).toBe('Page 1');
		expect(control('Previous page').getAttribute('aria-disabled')).toBe('true');
		expect(control('Next page').getAttribute('aria-disabled')).toBe('false');
		expect(pager().querySelector('nb-select').closest('[role="group"]').getAttribute('aria-label')).toBe(
			'Items per page'
		);
		expect(pager().textContent.replace(/\s+/g, ' ')).toContain('1 - 10 of 23 Items');
	});

	it('goes to a page with the keyboard as with a click', async () => {
		expect(control('Page 2').tabIndex).toBe(0);
		control('Page 2').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await settle();
		expect(current()).toBe('Page 2');
		expect(source.getPaging().page).toBe(2);

		control('Page 3').click();
		await settle();
		expect(current()).toBe('Page 3');

		control('First page').click(); // what Enter does on a link
		await settle();
		expect(current()).toBe('Page 1');
	});
});
