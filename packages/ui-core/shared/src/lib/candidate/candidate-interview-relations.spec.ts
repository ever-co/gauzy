import { of } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { ICandidateInterview, PermissionsEnum } from '@gauzy/contracts';
import { candidateInterviewRelations, hasOpenPanelSeat, panelVerdictCount } from './candidate-interview-relations';
import { CandidateInterviewInfoComponent } from './candidate-interview-info/candidate-interview-info.component';

/**
 * The panel's verdicts on a candidate (an interview's `feedbacks`) are read with ORG_CANDIDATES_VIEW, and the API
 * refuses that relation without it. The roles that run interviews (ORG_CANDIDATES_INTERVIEW_EDIT) do not hold it by
 * default, so the interview screens leave the relation out for them, and must not count verdicts they did not load.
 */
describe('candidateInterviewRelations', () => {
	const RELATIONS = ['feedbacks', 'interviewers', 'technologies', 'personalQualities', 'candidate'];

	it('keeps every relation for a user who may read the verdicts', () => {
		expect(candidateInterviewRelations(RELATIONS, true)).toEqual(RELATIONS);
	});

	it('leaves the verdicts out, and any path through them, for a user who may not', () => {
		expect(candidateInterviewRelations([...RELATIONS, 'feedbacks.interviewer'], false)).toEqual([
			'interviewers',
			'technologies',
			'personalQualities',
			'candidate'
		]);
	});

	it('leaves out the other paths the API refuses: a candidate’s verdicts and a criterion rating’s verdict', () => {
		expect(
			candidateInterviewRelations(
				['candidate.feedbacks', 'technologies.criterionsRatings.feedback', 'technologies.criterionsRatings'],
				false
			)
		).toEqual(['technologies.criterionsRatings']);
	});

	it('leaves a relation that only starts with the same letters alone', () => {
		expect(candidateInterviewRelations(['feedbacksArchive', 'candidate'], false)).toEqual([
			'feedbacksArchive',
			'candidate'
		]);
	});
});

describe('the verdict button of an interview', () => {
	const interview = (feedbacks: unknown[] | undefined, interviewers: unknown[]) =>
		({ feedbacks, interviewers }) as ICandidateInterview;

	it('counts the verdicts over the interviewers when they were loaded', () => {
		expect(panelVerdictCount(interview([{}], [{}, {}]))).toBe('(1/2)');
		expect(hasOpenPanelSeat(interview([{}], [{}, {}]))).toBe(true);
		expect(hasOpenPanelSeat(interview([{}, {}], [{}, {}]))).toBe(false);
	});

	it('shows no count, and does not fail, when they were not loaded', () => {
		expect(panelVerdictCount(interview(undefined, [{}, {}]))).toBe('');
		expect(hasOpenPanelSeat(interview(undefined, [{}, {}]))).toBe(true);
	});
});

describe('CandidateInterviewInfoComponent (the calendar’s interview card)', () => {
	function card(...granted: PermissionsEnum[]) {
		const interviews = {
			getAll: jest.fn().mockReturnValue(of({ items: [{ id: 'interview-1', candidateId: 'candidate-1' }] }))
		};
		const store = {
			selectedOrganization: { id: 'org-1', tenantId: 'tenant-1' },
			user: { tenantId: 'tenant-1' },
			hasPermission: jest.fn((permission: PermissionsEnum) => granted.includes(permission))
		};
		const component = TestBed.runInInjectionContext(
			() =>
				new CandidateInterviewInfoComponent(
					{ close: jest.fn() } as any,
					{ findByInterviewId: jest.fn().mockResolvedValue([]) } as any,
					{ getAll: jest.fn().mockReturnValue(of({ items: [] })) } as any,
					{ getCandidateById: jest.fn().mockResolvedValue({ id: 'candidate-1' }) } as any,
					{ open: jest.fn() } as any,
					{ instant: jest.fn((key: string) => key) } as any,
					{ success: jest.fn() } as any,
					interviews as any,
					store as any
				)
		);
		component.interviewId = 'interview-1';
		jest.spyOn(component, 'loadData').mockImplementation(() => undefined);
		return { component, interviews };
	}

	const relationsAskedFor = (interviews: { getAll: jest.Mock }) => interviews.getAll.mock.calls[0][0];

	it('asks for no verdicts without ORG_CANDIDATES_VIEW', async () => {
		const { component, interviews } = card(PermissionsEnum.ORG_CANDIDATES_INTERVIEW_EDIT);

		await component.ngOnInit();

		expect(relationsAskedFor(interviews)).not.toContain('feedbacks');
		expect(relationsAskedFor(interviews)).toEqual(['interviewers', 'technologies', 'personalQualities']);
	});

	it('asks for the verdicts with it', async () => {
		const { component, interviews } = card(PermissionsEnum.ORG_CANDIDATES_VIEW);

		await component.ngOnInit();

		expect(relationsAskedFor(interviews)).toContain('feedbacks');
	});
});
