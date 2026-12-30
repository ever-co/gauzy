import { HttpClient, HttpRequest, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { HubstaffSyncMode, IHubstaffRunPage } from '@gauzy/contracts';
import { HUBSTAFF_STAY_ON_EXPIRED_AUTHORIZATION } from '../../interceptors/hubstaff-token-interceptor';
import { HubstaffService } from './hubstaff.service';

const CONNECTION = '11111111-1111-4111-8111-111111111111';

/**
 * The server reads each connection's Hubstaff token itself: the page never fetches one, and no request it makes
 * carries one, in its address or its body.
 */
describe('HubstaffService (web)', () => {
	let service: HubstaffService;
	let backend: HttpTestingController;

	beforeEach(() => {
		TestBed.configureTestingModule({
			providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()]
		});
		service = new HubstaffService(TestBed.inject(HttpClient));
		backend = TestBed.inject(HttpTestingController);
	});

	afterEach(() => backend.verify());

	function carriesNoToken(request: HttpRequest<unknown>) {
		expect(request.params.has('token')).toBe(false);
		expect(request.urlWithParams).not.toMatch(/token=/);
		expect(JSON.stringify(request.body ?? {})).not.toMatch(/"token"/);
		expect(request.url).not.toMatch(/\/integration\/hubstaff\/(token|refresh-token)\//);
	}

	it('lists organizations by connection only', () => {
		service.getOrganizations(CONNECTION).subscribe();

		const request = backend.expectOne((candidate) => candidate.url.endsWith('/integration/hubstaff/organizations'));
		expect(request.request.params.get('integrationId')).toBe(CONNECTION);
		carriesNoToken(request.request);
		request.flush([]);
	});

	it('lists projects by connection only', () => {
		service.getProjects('42', CONNECTION).subscribe();

		const request = backend.expectOne((candidate) => candidate.url.endsWith('/integration/hubstaff/projects/42'));
		expect(request.request.params.get('integrationId')).toBe(CONNECTION);
		carriesNoToken(request.request);
		request.flush([]);
	});

	it('syncs projects by connection only', () => {
		service.syncProjects([{ id: 7 }], CONNECTION, 'org-1').subscribe();

		const request = backend.expectOne((candidate) => candidate.url.endsWith('/integration/hubstaff/sync-projects'));
		expect(request.request.body).toEqual({ projects: [{ sourceId: 7 }], organizationId: 'org-1', integrationId: CONNECTION });
		carriesNoToken(request.request);
		request.flush([]);
	});

	it('starts an automatic sync per Hubstaff organization by connection only', () => {
		service.autoSync({ integrationId: CONNECTION, hubstaffOrganizations: [{ id: 3 }], organizationId: 'org-1' }).subscribe();

		const request = backend.expectOne((candidate) => candidate.url.endsWith(`/integration/hubstaff/auto-sync/${CONNECTION}`));
		expect(request.request.body).toMatchObject({ gauzyId: 'org-1', sourceId: 3 });
		carriesNoToken(request.request);
		request.flush({});
	});

	it('syncs mapped organizations by connection only', () => {
		(service as unknown as { _entitiesToSync$: { next: (value: unknown) => void } })._entitiesToSync$.next({
			previousValue: [],
			currentValue: [{ entity: 'Organization', sync: true }]
		});

		service.autoSync({ integrationId: CONNECTION, hubstaffOrganizations: [{ id: 3 }], organizationId: 'org-1' }).subscribe();

		const request = backend.expectOne((candidate) => candidate.url.endsWith('/integration/hubstaff/sync-organizations'));
		expect(request.request.body).toEqual({ organizations: [{ sourceId: 3 }], organizationId: 'org-1', integrationId: CONNECTION });
		carriesNoToken(request.request);
		request.flush([]);
	});

	it('marks a read as staying on the page only when the page asks for it', () => {
		service.getOrganizations(CONNECTION).subscribe();
		service.getOrganizations(CONNECTION, { staysOnExpiredAuthorization: true }).subscribe();
		service.getProjects('42', CONNECTION, { staysOnExpiredAuthorization: true }).subscribe();

		const requests = backend.match((candidate) => candidate.url.includes('/integration/hubstaff/'));
		expect(requests.map(({ request }) => request.context.get(HUBSTAFF_STAY_ON_EXPIRED_AUTHORIZATION))).toEqual([
			false,
			true,
			true
		]);
		requests.forEach((request) => request.flush([]));
	});

	describe('sync runs', () => {
		const RUNS = `/integration/hubstaff/${CONNECTION}/runs`;

		it('reads and changes the sync options of a connection', () => {
			service.getSyncState(CONNECTION).subscribe();
			service
				.updateSyncOptions(CONNECTION, { syncMode: HubstaffSyncMode.CHANGES, updateMarginHours: 24 })
				.subscribe();

			const [read, change] = backend.match((candidate) =>
				candidate.url.endsWith(`/integration/hubstaff/${CONNECTION}/sync-state`)
			);
			expect(read.request.method).toBe('GET');
			expect(change.request.method).toBe('PUT');
			expect(change.request.body).toEqual({ syncMode: 'CHANGES', updateMarginHours: 24 });
			carriesNoToken(change.request);
			read.flush({});
			change.flush({});
		});

		it('starts a run with the key it is given, and makes a new one each time it is asked', () => {
			const input = { hubstaffOrganizationId: '3', start: '2026-03-01', end: '2026-03-31' };
			service.startRun(CONNECTION, input, 'key-1').subscribe();

			const request = backend.expectOne((candidate) => candidate.url.endsWith(RUNS));
			expect(request.request.method).toBe('POST');
			expect(request.request.headers.get('Idempotency-Key')).toBe('key-1');
			expect(request.request.body).toEqual(input);
			carriesNoToken(request.request);
			request.flush({ id: 'run-1' });

			expect(service.newRunKey()).not.toBe(service.newRunKey());
		});

		it('lists runs from the newest, and goes on from a cursor', () => {
			const pages: IHubstaffRunPage[] = [];
			service.getRuns(CONNECTION).subscribe((page) => pages.push(page));
			service.getRuns(CONNECTION, 'a+cursor/=').subscribe((page) => pages.push(page));

			const [first, next] = backend.match((candidate) => candidate.url.endsWith(RUNS));
			expect(first.request.params.has('cursor')).toBe(false);
			expect(next.request.params.get('cursor')).toBe('a+cursor/=');
			first.flush({ items: [], nextCursor: 'a+cursor/=' });
			next.flush({ items: [] });
			expect(pages).toHaveLength(2);
		});

		it('reads a run and asks it to stop', () => {
			service.getRun(CONNECTION, 'run-1').subscribe();
			service.cancelRun(CONNECTION, 'run-1').subscribe();

			const read = backend.expectOne((candidate) => candidate.url.endsWith(`${RUNS}/run-1`));
			const cancel = backend.expectOne((candidate) => candidate.url.endsWith(`${RUNS}/run-1/cancel`));
			expect(read.request.method).toBe('GET');
			expect(cancel.request.method).toBe('POST');
			read.flush({});
			cancel.flush({});
		});
	});
});
