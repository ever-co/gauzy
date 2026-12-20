import { HttpClient, HttpRequest, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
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
});
