// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	PermissionsService: class PermissionsService {}
}));

import { of, throwError } from 'rxjs';
import { AdminProcessKind } from '@gauzy/contracts';
import { apiError, renderPage, textOf, worker } from '../../testing/console-fixtures';
import { AdminWorkersComponent } from './admin-workers.component';

describe('AdminWorkersComponent', () => {
	const api = { workers: jest.fn() };

	beforeEach(() => {
		jest.resetAllMocks();
		api.workers.mockReturnValue(
			of([
				worker({
					jobs: [
						{ jobId: 'mail', jobName: 'Mail retry', enabled: true, running: true },
						{ jobId: 'goals', jobName: 'Goal sweep', enabled: false, running: false }
					]
				}),
				worker({
					nodeId: 'api-1',
					processKind: AdminProcessKind.API,
					release: null,
					lost: true,
					lastSeenAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
					jobs: [],
					queues: []
				})
			])
		);
	});

	const render = () => renderPage(AdminWorkersComponent, { api });

	it('lists each process with its kind, release, jobs and queues', () => {
		const { text, el } = render();
		const row = text('worker-worker-1');
		expect(row).toContain('worker-1 Worker Reporting Last seen 20 seconds ago 122.1.0');
		expect(row).toContain('Jobs: 2');
		expect(row).toContain('Mail retry running');
		expect(row).toContain('Goal sweep turned off');
		expect(row).toContain('mail');
		expect(el.querySelector('[data-test="worker-worker-1"] details a')?.getAttribute('href')).toBe(
			'/pages/settings/administration/jobs/mail'
		);
	});

	it('puts a process that stopped reporting first and says since when', () => {
		const { el, text } = render();
		const rows = [...el.querySelectorAll('[data-test="workers"] tbody tr')].map(textOf);
		expect(rows[0]).toContain('api-1 API Not reporting Last seen 3 hours ago');
		expect(text('worker-api-1')).toContain('None');
	});

	it('says that no process has reported', () => {
		api.workers.mockReturnValue(of([]));
		expect(render().text('empty')).toBe('No process has reported yet');
	});

	it('says why when the API refuses', () => {
		api.workers.mockReturnValue(throwError(() => apiError(403, 'ADMIN_OPERATOR_REQUIRED')));
		expect(render().text('notice')).toBe('Only the operator of this installation can open this page');
	});
});
