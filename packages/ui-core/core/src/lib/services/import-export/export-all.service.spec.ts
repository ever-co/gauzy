import { HttpClient, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { API_PREFIX } from '@gauzy/ui-core/common';
import { ExportAllService } from './export-all.service';

describe('ExportAllService', () => {
	let service: ExportAllService;
	let backend: HttpTestingController;

	beforeEach(() => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		service = new ExportAllService(TestBed.inject(HttpClient));
		backend = TestBed.inject(HttpTestingController);
	});

	afterEach(() => backend.verify());

	it('asks for the whole archive without naming a table', () => {
		service.downloadAllTables().subscribe();

		const { request } = backend.expectOne(({ url }) => url === `${API_PREFIX}/export`);
		expect(request.responseType).toBe('blob');
		// The server parses `data` and refuses a request without it.
		expect(request.params.get('data')).toBe('{}');
	});

	it('names the chosen tables', () => {
		service.downloadSpecificTable(['country']).subscribe();

		const { request } = backend.expectOne(({ url }) => url === `${API_PREFIX}/export/filter`);
		expect(JSON.parse(request.params.get('data'))).toEqual({ entities: { names: ['country'] } });
	});
});
