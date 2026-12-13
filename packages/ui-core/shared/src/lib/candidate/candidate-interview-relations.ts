import { ICandidateInterview } from '@gauzy/contracts';

/** The interview relation that holds the panel's verdicts on the candidate. */
export const CANDIDATE_INTERVIEW_VERDICTS_RELATION = 'feedbacks';

/**
 * The relations to load interviews with: the ones asked for, less the panel's verdicts (`feedbacks`, and any path
 * through them) for a user who may not read verdicts. The API refuses that relation without ORG_CANDIDATES_VIEW, and
 * the roles that run interviews (ORG_CANDIDATES_INTERVIEW_EDIT) do not hold it by default, so asking for it would
 * fail their whole interview list.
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
		(relation) =>
			relation !== CANDIDATE_INTERVIEW_VERDICTS_RELATION &&
			!relation.startsWith(`${CANDIDATE_INTERVIEW_VERDICTS_RELATION}.`)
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
