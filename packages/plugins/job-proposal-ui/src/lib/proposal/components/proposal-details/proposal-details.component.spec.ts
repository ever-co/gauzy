import { of } from 'rxjs';
import { IProposal, IProposalNeighbours } from '@gauzy/contracts';
import { ProposalDetailsComponent } from './proposal-details.component';

/**
 * The details page's Previous / Next lookup: one request to `GET /proposal/:id/neighbours`, the
 * buttons disabled until it answers (and after a failure), and an answer for a proposal that is no
 * longer open dropped. The component class is built with stand-in services: the lookup does not
 * touch the template.
 */

const PROPOSAL_ID = '00000000-0000-4000-8000-000000000021';
const OTHER_ID = '00000000-0000-4000-8000-000000000032';
const EMPLOYEE_ID = '00000000-0000-4000-8000-0000000000e1';

const proposalOf = (id: string): IProposal =>
	({
		id,
		tenantId: '00000000-0000-4000-8000-00000000000a',
		organizationId: '00000000-0000-4000-8000-0000000000a1',
		jobPostContent: '<p>Job</p>',
		proposalContent: '<p>Proposal</p>'
	}) as IProposal;

const neighboursOf = (previousId: string | null, nextId: string | null): IProposalNeighbours => ({
	previous: previousId
		? { id: previousId, valueDate: new Date('2026-02-01'), createdAt: new Date('2026-02-01') }
		: null,
	next: nextId ? { id: nextId, valueDate: null, createdAt: new Date('2026-01-01') } : null
});

/** A promise the test settles by hand. */
function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe('ProposalDetailsComponent neighbours', () => {
	let component: ProposalDetailsComponent;
	let proposalsService: { getNeighbours: jest.Mock; getPage: jest.Mock };
	let store: { user$: unknown; selectedEmployee: { id: string } | null };
	let router: { navigate: jest.Mock };

	/** Runs the lookup for a proposal, as opening it does. */
	const load = (proposal: IProposal): Promise<void> => component['loadNeighbours'](proposal);

	beforeEach(() => {
		proposalsService = { getNeighbours: jest.fn(), getPage: jest.fn() };
		store = { user$: of(null), selectedEmployee: null };
		router = { navigate: jest.fn().mockResolvedValue(true) };
		component = new ProposalDetailsComponent(
			{ data: of() } as any,
			store as any,
			{ bypassSecurityTrustHtml: (html: string) => html } as any,
			router as any,
			proposalsService as any
		);
	});

	it('asks the server once when a proposal opens, and never reads the list page by page', async () => {
		proposalsService.getNeighbours.mockResolvedValue(neighboursOf('p-previous', 'p-next'));
		component.proposal = proposalOf(PROPOSAL_ID);

		component.setProposal();
		// setProposal starts the lookup without awaiting it.
		await new Promise((done) => setTimeout(done, 0));

		expect(proposalsService.getNeighbours).toHaveBeenCalledTimes(1);
		expect(proposalsService.getNeighbours).toHaveBeenCalledWith(PROPOSAL_ID, {});
		expect(proposalsService.getPage).not.toHaveBeenCalled();
		expect(component.previousProposal?.id).toBe('p-previous');
		expect(component.nextProposal?.id).toBe('p-next');
	});

	it('passes the employee selected in the header', async () => {
		store.selectedEmployee = { id: EMPLOYEE_ID };
		proposalsService.getNeighbours.mockResolvedValue(neighboursOf(null, 'p-next'));

		await load(proposalOf(PROPOSAL_ID));

		expect(proposalsService.getNeighbours).toHaveBeenCalledWith(PROPOSAL_ID, { employeeId: EMPLOYEE_ID });
		expect(component.previousProposal).toBeNull();
		expect(component.nextProposal?.id).toBe('p-next');
	});

	it('keeps both buttons disabled while the lookup runs, clearing the last proposal’s neighbours', async () => {
		proposalsService.getNeighbours.mockResolvedValueOnce(neighboursOf('p-previous', 'p-next'));
		await load(proposalOf(PROPOSAL_ID));
		expect(component.previousProposal).not.toBeNull();

		const pending = deferred<IProposalNeighbours>();
		proposalsService.getNeighbours.mockReturnValueOnce(pending.promise);
		const loading = load(proposalOf(OTHER_ID));

		expect(component.previousProposal).toBeNull();
		expect(component.nextProposal).toBeNull();

		pending.resolve(neighboursOf('q-previous', null));
		await loading;
		expect(component.previousProposal?.id).toBe('q-previous');
		expect(component.nextProposal).toBeNull();
	});

	it('leaves both buttons disabled when the lookup fails', async () => {
		proposalsService.getNeighbours.mockRejectedValue(new Error('404'));

		await expect(load(proposalOf(PROPOSAL_ID))).resolves.toBeUndefined();

		expect(component.previousProposal).toBeNull();
		expect(component.nextProposal).toBeNull();
	});

	it('drops an answer that arrives after another proposal was opened', async () => {
		const first = deferred<IProposalNeighbours>();
		const second = deferred<IProposalNeighbours>();
		proposalsService.getNeighbours.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

		const loadingFirst = load(proposalOf(PROPOSAL_ID));
		const loadingSecond = load(proposalOf(OTHER_ID));

		second.resolve(neighboursOf('second-previous', 'second-next'));
		await loadingSecond;
		first.resolve(neighboursOf('first-previous', 'first-next'));
		await loadingFirst;

		expect(component.previousProposal?.id).toBe('second-previous');
		expect(component.nextProposal?.id).toBe('second-next');
	});

	it('drops an answer that arrives after the page was closed', async () => {
		const pending = deferred<IProposalNeighbours>();
		proposalsService.getNeighbours.mockReturnValueOnce(pending.promise);

		const loading = load(proposalOf(PROPOSAL_ID));
		component.ngOnDestroy();
		pending.resolve(neighboursOf('p-previous', 'p-next'));
		await loading;

		expect(component.previousProposal).toBeNull();
		expect(component.nextProposal).toBeNull();
	});

	it('does not ask without a proposal id', async () => {
		await load({ ...proposalOf(PROPOSAL_ID), id: undefined });
		expect(proposalsService.getNeighbours).not.toHaveBeenCalled();
	});

	it('opens a neighbour’s page from the buttons and from K / J', async () => {
		proposalsService.getNeighbours.mockResolvedValue(neighboursOf('p-previous', 'p-next'));
		component.proposal = proposalOf(PROPOSAL_ID);
		await load(component.proposal);

		component.openProposal(component.previousProposal);
		expect(router.navigate).toHaveBeenLastCalledWith(['/pages/sales/proposals/details', 'p-previous']);

		component.onKeydown(new KeyboardEvent('keydown', { key: 'j' }));
		expect(router.navigate).toHaveBeenLastCalledWith(['/pages/sales/proposals/details', 'p-next']);

		component.openProposal(null);
		expect(router.navigate).toHaveBeenCalledTimes(2);
	});
});
