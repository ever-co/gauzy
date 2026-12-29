import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ITaxCategory, ITaxRatePart } from '../tax-ui.models';
import { TaxApiService } from './tax-api.service';

const scope = { organizationId: 'org-1', tenantId: 'tenant-1' };
const owner = { organizationId: 'org-1', tenantId: 'tenant-1' };

/** The requests the tax routes get. */
describe('TaxApiService', () => {
	let api: TaxApiService;
	let http: HttpTestingController;

	beforeEach(() => {
		api = TestBed.inject(TaxApiService);
		http = TestBed.inject(HttpTestingController);
	});

	afterEach(() => http.verify());

	it('reads every page of a list, the deleted records too', () => {
		const rows = (count: number, from: number) =>
			Array.from({ length: count }, (_, index) => ({ id: `c-${from + index}` }) as ITaxCategory);
		let read: ITaxCategory[] = [];
		api.categories.all(scope).subscribe((records) => (read = records));

		const first = http.expectOne(({ url }) => url === '/api/tax-categories/pagination');
		const asked = decodeURIComponent(first.request.params.toString());
		expect(asked).toContain('where[organizationId]=org-1');
		expect(asked).toContain('where[tenantId]=tenant-1');
		expect(asked).toContain('withDeleted=true');
		expect(asked).toContain('take=100');
		expect(asked).toContain('skip=1');
		first.flush({ items: rows(100, 0), total: 130 });

		const second = http.expectOne(({ url }) => url === '/api/tax-categories/pagination');
		expect(second.request.params.get('skip')).toBe('2');
		second.flush({ items: rows(30, 100), total: 130 });

		expect(read).toHaveLength(130);
		expect(new Set(read.map(({ id }) => id)).size).toBe(130);
	});

	it('stops at a page that comes back empty', () => {
		let read: ITaxCategory[] | undefined;
		api.categories.all(scope).subscribe((records) => (read = records));
		http.expectOne(({ url }) => url === '/api/tax-categories/pagination').flush({ items: [], total: 5 });
		expect(read).toEqual([]);
	});

	it('writes a record for its organization', () => {
		api.regimes.create(scope, { name: 'Export', code: 'EXPORT' }).subscribe();
		const created = http.expectOne({ method: 'POST', url: '/api/tax-regimes' });
		expect(created.request.body).toEqual({ name: 'Export', code: 'EXPORT', ...owner });

		api.rates.update('rate-1', scope, { code: null }).subscribe();
		const updated = http.expectOne({ method: 'PUT', url: '/api/tax-rates/rate-1' });
		expect(updated.request.body).toEqual({ code: null, ...owner });
	});

	it('deletes and restores through the routes that keep the record', () => {
		api.rates.remove('rate-1').subscribe();
		http.expectOne({ method: 'DELETE', url: '/api/tax-rates/rate-1' });
		api.rates.recover('rate-1').subscribe();
		http.expectOne({ method: 'PUT', url: '/api/tax-rates/rate-1/recover' });
	});

	it('names the organization on every part: the API checks it there', () => {
		const part = { sequence: 1, partType: 'TAX', factorPercent: 100 } as ITaxRatePart;
		api.setParts('rate-1', scope, [part]).subscribe();
		const { request } = http.expectOne({ method: 'PUT', url: '/api/tax-rates/rate-1/parts' });
		expect(request.body).toEqual({ parts: [{ ...part, ...owner }] });
	});

	it('replaces the rates of a regime', () => {
		api.setRegimeRates('regime-1', ['rate-1', 'rate-2']).subscribe();
		const { request } = http.expectOne({ method: 'PUT', url: '/api/tax-regimes/regime-1/rates' });
		expect(request.body).toEqual({ taxRateIds: ['rate-1', 'rate-2'] });
	});

	it('takes an empty answer about the regime as "none applies"', () => {
		const answers: unknown[] = [];
		for (const body of [null, {}, { taxRegimeId: 'regime-1' }]) {
			api.resolveRegime({}).subscribe((regime) => answers.push(regime));
			http.expectOne({ method: 'POST', url: '/api/tax-regimes/resolve' }).flush(body);
		}
		expect(answers).toEqual([null, null, { taxRegimeId: 'regime-1' }]);
	});
});
