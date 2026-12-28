// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	PermissionsService: class PermissionsService {}
}));

import { of, throwError } from 'rxjs';
import { apiError, queues, renderPage, textOf } from '../../testing/console-fixtures';
import { AdminQueuesComponent } from './admin-queues.component';

describe('AdminQueuesComponent', () => {
	const api = { queues: jest.fn() };

	beforeEach(() => {
		jest.resetAllMocks();
		api.queues.mockReturnValue(of(queues()));
	});

	function render() {
		const page = renderPage(AdminQueuesComponent, { api });
		const cells = (selector: string) => [...page.el.querySelectorAll(`${selector} td`)].map(textOf);
		return { ...page, cells };
	}

	it('shows the counts of each queue, and a dash where a count is not known', () => {
		expect(render().cells('[data-test="queue-mail"]')).toEqual([
			'mail',
			'1,204',
			'2',
			'0',
			'3',
			'998',
			'2 min 5 sec',
			'–',
			'worker-1'
		]);
	});

	it('says why a queue has no counts, and that no process serves it', () => {
		api.queues.mockReturnValue(
			of(
				queues({
					queues: [
						{ name: 'reports', servedBy: ['worker-2'], state: 'NOT_VISIBLE', counts: null },
						{ name: 'exports', servedBy: [], state: 'UNREACHABLE', counts: null }
					]
				})
			)
		);
		const { cells } = render();
		expect(cells('[data-test="queue-reports"]')).toEqual([
			'reports',
			'Served by another process, not counted here',
			'worker-2'
		]);
		expect(cells('[data-test="queue-exports"]')).toEqual([
			'exports',
			'The queue store did not answer',
			'No process'
		]);
	});

	it('says that an installation without queues runs its work inside each process, and still shows the backlogs', () => {
		api.queues.mockReturnValue(of(queues({ mode: 'INLINE', queues: [] })));
		const { text, find } = render();
		expect(text('inline')).toBe('This installation uses no queues: each process runs its background work itself');
		expect(find('queues')).toBeNull();
		expect(text('backlog-outbox')).toContain('search-index 7 1 30 min');
	});

	it('shows what waits outside the queues, with the age of the oldest when the counts were read', () => {
		const { text } = render();
		expect(text('backlog-outbox')).toContain('search-index 7 1 30 min All events, each counted once 7 1 30 min');
		expect(text('backlog-webhooks')).toContain('Nothing is pending');
	});

	it('does not call a total what is not the sum of the rows', () => {
		const oldestAt = '2026-12-20T05:30:00.000Z';
		const backlog = {
			// Two events that wait for two consumers, and deliveries of a subscription without failures, not named.
			outbox: {
				pending: 2,
				failing: 0,
				oldestAt,
				consumers: ['search-index', 'mail'].map((consumerKey) => ({
					consumerKey,
					pending: 2,
					failing: 0,
					oldestAt
				}))
			},
			webhooks: {
				pending: 9,
				failing: 1,
				oldestAt,
				endpoints: [{ subscriptionId: 'crm', tenantId: 'tenant-1', pending: 3, failing: 1, oldestAt }]
			}
		};
		api.queues.mockReturnValue(of(queues({ backlog })));
		const { text } = render();
		expect(text('backlog-outbox')).toContain(
			'search-index 2 0 30 min mail 2 0 30 min All events, each counted once 2 0 30 min'
		);
		expect(text('backlog-webhooks')).toContain(
			'crm 3 1 30 min All subscriptions, with or without failures 9 1 30 min'
		);
		expect(text('backlog-outbox')).toContain('Listed are the consumers furthest behind, 50 at most');
		expect(text('backlog-webhooks')).toContain('Listed are the subscriptions with failures, 50 at most');
	});

	it('says why when the API refuses, and offers to try again after a failure', () => {
		api.queues.mockReturnValue(throwError(() => apiError(500)));
		const { text, click, find } = render();
		expect(text('notice')).toContain('The server did not answer.');
		api.queues.mockReturnValue(of(queues()));
		click('retry');
		expect(find('queues')).not.toBeNull();
	});
});
