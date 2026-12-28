import { HttpClient, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ProductService } from './product.service';

describe('ProductService (web)', () => {
	it('narrows the translated products to what was asked for, under the name the API reads', () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const backend = TestBed.inject(HttpTestingController);
		const service = new ProductService(TestBed.inject(HttpClient));

		service.getAllTranslated(
			{ relations: ['variants'], findInput: { organizationId: 'org-1' } },
			{ page: 2, take: 100 },
			'en'
		);

		const { request } = backend.expectOne((candidate) => candidate.url.endsWith('/products/local/en'));
		expect(JSON.parse(request.params.get('data') ?? '')).toEqual({
			relations: ['variants'],
			findInput: { organizationId: 'org-1' }
		});
		expect(request.params.get('page')).toBe('2');
		expect(request.params.get('take')).toBe('100');
		backend.verify();
	});
});
