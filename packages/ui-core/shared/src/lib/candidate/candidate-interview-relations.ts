import { ICandidateInterview } from '@gauzy/contracts';

/** The interview relation that holds the panel's verdicts on the candidate. */
export const CANDIDATE_INTERVIEW_VERDICTS_RELATION = 'feedbacks';

/**
 * The relation names that load verdicts on the way: an interview's or a candidate's `feedbacks`, and a criterion
 * rating's `feedback`. The API asks for ORG_CANDIDATES_VIEW on each of them.
 */
const VERDICT_RELATION_SEGMENTS: ReadonlySet<string> = new Set([CANDIDATE_INTERVIEW_VERDICTS_RELATION, 'feedback']);

/**
 * The relations to load interviews with: the ones asked for, less every path that loads the panel's verdicts
 * (`feedbacks`, `candidate.feedbacks`, `technologies.criterionsRatings.feedback`, …) for a user who may not read
 * verdicts. The API refuses those relations without ORG_CANDIDATES_VIEW, and the roles that run interviews
 * (ORG_CANDIDATES_INTERVIEW_EDIT) do not hold it by default, so asking for one would fail their whole interview list.
 *
 * @param relations The relations the screen loads interviews with.
 * @param canReadVerdicts Whether the user holds ORG_CANDIDATES_VIEW.
 * @returns The relations to ask for.
 */
export function candidateInterviewRelations(relations: string[], canReadVerdicts: boolean): string[] {
	if (canReadVerdicts) {
		return relations;
	}
	return relations.filter(
		(relation) => !relation.split('.').some((segment) => VERDICT_RELATION_SEGMENTS.has(segment))
	);
}

/**
 * Whether the interview may still take a verdict: fewer verdicts than interviewers. When the verdicts were not loaded
 * (the user may not read them), the screen cannot count them and leaves the decision to the verdict dialog and the API.
 *
 * @param interview The interview, loaded with or without its verdicts.
 */
export function hasOpenPanelSeat(interview: Pick<ICandidateInterview, 'feedbacks' | 'interviewers'>): boolean {
	if (!interview.feedbacks) {
		return true;
	}
	return interview.feedbacks.length !== (interview.interviewers?.length ?? 0);
}

/**
 * The count of verdicts over interviewers shown beside the verdict button, `(1/2)`, or nothing when the verdicts were
 * not loaded.
 *
 * @param interview The interview, loaded with or without its verdicts.
 */
export function panelVerdictCount(interview: Pick<ICandidateInterview, 'feedbacks' | 'interviewers'>): string {
	if (!interview.feedbacks) {
		return '';
	}
	return `(${interview.feedbacks.length}/${interview.interviewers?.length ?? 0})`;
}
