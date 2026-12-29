import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { NumberingApiService } from './numbering-api.service';

describe('NumberingApiService', () => {
	let api: NumberingApiService;
	let http: HttpTestingController;

	beforeEach(() => {
		api = TestBed.inject(NumberingApiService);
		http = TestBed.inject(HttpTestingController);
	});

	afterEach(() => http.verify());

	it('reads the rows of the list', () => {
		let keys: string[] = [];
		api.list().subscribe((series) => (keys = series.map(({ key }) => key)));
		http.expectOne({ method: 'GET', url: '/api/sequences' }).flush({ items: [{ key: 'ORDER' }], total: 1 });
		expect(keys).toEqual(['ORDER']);
	});

	it('states nothing but the change in a write: the API refuses a member it does not know', () => {
		api.update('s-1', { prefix: 'A-' }).subscribe();
		expect(http.expectOne({ method: 'PUT', url: '/api/sequences/s-1' }).request.body).toEqual({ prefix: 'A-' });

		api.advance('s-1', 90).subscribe();
		expect(http.expectOne({ method: 'POST', url: '/api/sequences/s-1/advance' }).request.body).toEqual({
			nextValue: 90
		});

		api.restart('s-1').subscribe();
		expect(http.expectOne({ method: 'POST', url: '/api/sequences/s-1/reset' }).request.body).toEqual({});
	});

	it('names the sales channels by id', () => {
		let name: string | undefined;
		api.channelNames().subscribe((names) => (name = names.get('c-1')));
		http.expectOne('/api/channels?take=100').flush({ items: [{ id: 'c-1', name: 'Web shop' }], total: 1 });
		expect(name).toBe('Web shop');
	});
});
