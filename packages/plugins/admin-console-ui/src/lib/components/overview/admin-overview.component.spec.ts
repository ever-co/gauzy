// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	PermissionsService: class PermissionsService {}
}));

import { of, throwError } from 'rxjs';
import { DeadLetterStatus, PermissionsEnum } from '@gauzy/contracts';
import { apiError, job, letter, queues, renderPage, storeWith, worker } from '../../testing/console-fixtures';
import { AdminConsolePermission } from '../../admin-console-ui.constants';
import { AdminOverviewComponent } from './admin-overview.component';

describe('AdminOverviewComponent', () => {
	const api = { jobs: jest.fn(), workers: jest.fn(), queues: jest.fn(), deadLetters: jest.fn() };

	beforeEach(() => {
		jest.resetAllMocks();
		api.jobs.mockReturnValue(
			of([
				job({ jobId: 'a' }),
				job({ jobId: 'b', summary: { consecutiveFailures: 2 } }),
				job({ jobId: 'c', control: { jobId: 'c', paused: true, version: 1 } })
			])
		);
		api.workers.mockReturnValue(of([worker(), worker({ nodeId: 'worker-2', lost: true })]));
		api.queues.mockReturnValue(of(queues()));
		api.deadLetters.mockReturnValue(of({ items: [letter('1')], total: 1_204 }));
	});

	it('links to each area with what stands there, read from the area’s own route', () => {
		const { text, el } = renderPage(AdminOverviewComponent, { api });
		expect(text('area-jobs')).toContain('Total: 3, failing: 1, paused: 1');
		expect(text('area-workers')).toContain('Total: 2, not reporting: 1');
		expect(text('area-queues')).toContain(
			'Queues: 1, jobs waiting: 1,204, events and deliveries pending: 7, failing: 1'
		);
		expect(text('area-dead-letters')).toContain('Waiting for a decision: 1,204');
		expect(api.deadLetters).toHaveBeenCalledWith({ status: DeadLetterStatus.NEW, limit: 1 });
		const links = [...el.querySelectorAll('[data-test="areas"] a')].map((link) => link.getAttribute('href'));
		expect(links).toEqual(
			['jobs', 'workers', 'queues', 'dead-letters'].map((path) => `/pages/settings/administration/${path}`)
		);
	});

	it('asks for nothing the person has no permission for', () => {
		const { find } = renderPage(AdminOverviewComponent, { api, permissions: [AdminConsolePermission.JOBS_VIEW] });
		expect(find('area-jobs')).not.toBeNull();
		expect(find('area-dead-letters')).toBeNull();
		expect(api.deadLetters).not.toHaveBeenCalled();
	});

	it('tells a tenant administrator, in one sentence, that the operator’s areas are not theirs', () => {
		const { find, text } = renderPage(AdminOverviewComponent, { api, permissions: [AdminConsolePermission.VIEW] });
		expect(text('operator-only')).toContain('open only to the operator of this installation');
		expect(find('areas')).toBeNull();
		expect(find('refresh')).toBeNull();
		expect(api.jobs).not.toHaveBeenCalled();
	});

	it('says it once when the API refuses the person as the operator', () => {
		for (const read of Object.values(api)) {
			read.mockReturnValue(throwError(() => apiError(403, 'ADMIN_OPERATOR_REQUIRED')));
		}
		const { find, text } = renderPage(AdminOverviewComponent, { api });
		expect(text('operator-only')).toContain('open only to the operator of this installation');
		expect(find('notice')).toBeNull();
		expect(find('areas')).toBeNull();
	});

	it('says what to do when the installation names no operator', () => {
		for (const read of Object.values(api)) {
			read.mockReturnValue(throwError(() => apiError(403, 'ADMIN_OPERATOR_NOT_NAMED')));
		}
		const { find, text } = renderPage(AdminOverviewComponent, { api });
		expect(text('notice')).toContain('Name the operators in EVER_OPERATOR_USER_IDS on the server.');
		expect(find('operator-only')).toBeNull();
		expect(find('areas')).toBeNull();
	});

	it('asks again on refresh, for an operator who was named meanwhile', () => {
		for (const read of Object.values(api)) {
			read.mockReturnValue(throwError(() => apiError(403, 'ADMIN_OPERATOR_NOT_NAMED')));
		}
		const { click, find, text } = renderPage(AdminOverviewComponent, { api });
		expect(find('areas')).toBeNull();
		api.jobs.mockReturnValue(of([]));
		api.workers.mockReturnValue(of([]));
		api.queues.mockReturnValue(of(queues()));
		api.deadLetters.mockReturnValue(of({ items: [], total: 0 }));
		click('refresh');
		expect(find('notice')).toBeNull();
		expect(text('area-jobs')).toContain('Total: 0');
		expect(text('area-dead-letters')).toContain('Waiting for a decision: 0');
	});

	it('says that the console is not turned on when its routes are not there', () => {
		for (const read of Object.values(api)) read.mockReturnValue(throwError(() => apiError(404)));
		const { text } = renderPage(AdminOverviewComponent, { api });
		expect(text('notice')).toBe('The administration console is not turned on');
	});

	it('keeps the areas that answered beside one that did not', () => {
		api.queues.mockReturnValue(throwError(() => apiError(503)));
		const { text } = renderPage(AdminOverviewComponent, { api });
		expect(text('area-queues')).toContain('No answer, open the page to try again');
		expect(text('area-jobs')).toContain('Total: 3');
	});

	it('says that an area did not answer a refresh, and does not show its old counts as new ones', () => {
		const { click, text } = renderPage(AdminOverviewComponent, { api });
		expect(text('area-workers')).toContain('Total: 2');
		api.workers.mockReturnValue(throwError(() => apiError(503)));
		click('refresh');
		expect(text('area-workers')).toContain('No answer, open the page to try again');
		expect(text('area-workers')).not.toContain('Total: 2');
	});

	it.each([
		['UNREACHABLE', 'warn'],
		['NOT_VISIBLE', 'quiet']
	] as const)('says how many queues have no counts (%s) instead of none waiting', (state, tone) => {
		const [mail] = queues().queues;
		const reports = { name: 'reports', servedBy: ['worker-2'], state, counts: null };
		const backlog = {
			outbox: { pending: 0, failing: 0, oldestAt: null, consumers: [] },
			webhooks: { pending: 0, failing: 0, oldestAt: null, endpoints: [] }
		};
		api.queues.mockReturnValue(of(queues({ queues: [mail, reports], backlog })));
		const { text, find } = renderPage(AdminOverviewComponent, { api });
		expect(text('area-queues')).toContain('Queues: 2, not counted: 1, jobs waiting in the others: 1,204');
		expect(find('area-queues')?.querySelector('.dot')?.getAttribute('data-tone')).toBe(tone);
	});

	it('says when the installation uses no queues', () => {
		api.queues.mockReturnValue(of(queues({ mode: 'INLINE', queues: [] })));
		const { text } = renderPage(AdminOverviewComponent, { api });
		expect(text('area-queues')).toContain('No queues in use, events and deliveries pending: 7, failing: 1');
	});

	it('links to the administration pages kept elsewhere, each with its own permission', () => {
		const permissions = [AdminConsolePermission.VIEW, PermissionsEnum.ORG_USERS_VIEW];
		const { el } = renderPage(AdminOverviewComponent, { api, store: storeWith(permissions) });
		const links = [...el.querySelectorAll('[data-test="related"] a')].map((link) => link.getAttribute('href'));
		expect(links).toEqual(['/pages/users']);
	});

	it('reads the counts again on refresh', () => {
		const { click, text } = renderPage(AdminOverviewComponent, { api });
		api.jobs.mockReturnValue(of([]));
		click('refresh');
		expect(text('area-jobs')).toContain('Total: 0, failing: 0, paused: 0');
	});
});
