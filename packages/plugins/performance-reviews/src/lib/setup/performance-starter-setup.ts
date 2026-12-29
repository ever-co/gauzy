import {
	IFocusAreaCreateInput,
	IRatingCriterionCreateInput,
	IRatingScaleCreateInput,
	IReviewTemplate,
	IReviewTemplateQuestions,
	QuestionType,
	RatingCriterionKindEnum,
	ResponseKindEnum
} from '@gauzy/contracts';

/** What an organization starts with, so that it can run a review before it has set anything up. */

type Weighted<T> = T & {
	/** Its share of 100 in the starter template. */
	weight: number;
};

/** Without bands, each point gets the scores nearest to it. */
export const STARTER_SCALE: IRatingScaleCreateInput = {
	name: 'Five points',
	points: [
		{ value: 1, label: 'Unsatisfactory', description: 'Results are far from what the role asks for.' },
		{ value: 2, label: 'Needs improvement', description: 'Meets some expectations and falls short of others.' },
		{ value: 3, label: 'Meets expectations', description: 'Does reliably what the role asks for.' },
		{ value: 4, label: 'Exceeds expectations', description: 'Often does more than the role asks for.' },
		{ value: 5, label: 'Outstanding', description: 'Sets the example for others in the role.' }
	]
};

export const STARTER_FOCUS_AREAS: ReadonlyArray<Weighted<IFocusAreaCreateInput>> = [
	{ name: 'Delivery', description: 'Getting the agreed results done on time.', weight: 50 },
	{ name: 'Quality', description: 'Work that is correct and lasts.', weight: 30 },
	{ name: 'Collaboration', description: 'Helping the team and other teams succeed.', weight: 20 }
];

export const STARTER_CRITERIA: ReadonlyArray<Weighted<IRatingCriterionCreateInput>> = [
	{ name: 'Results', description: 'Reaches the goals agreed for the period.', weight: 20 },
	{ name: 'Quality of work', description: 'Delivers careful, complete work.', weight: 20 },
	{ name: 'Communication', description: 'Shares information clearly and in time.', weight: 15 },
	{ name: 'Teamwork', description: 'Supports others and accepts support.', weight: 15 },
	{ name: 'Ownership', description: 'Takes responsibility and follows through.', weight: 15 },
	{ name: 'Learning and growth', description: 'Learns from experience and builds new skills.', weight: 15 }
].map((criterion) => ({ ...criterion, kind: RatingCriterionKindEnum.GENERAL }));

/** One set of open questions; none has to be answered. */
function openQuestions(questions: Record<string, string>) {
	return {
		version: 1,
		sections: [
			{
				key: 'open',
				questions: Object.entries(questions).map(([key, label]) => ({
					key,
					type: QuestionType.LONG_TEXT,
					labels: { en: label }
				}))
			}
		]
	};
}

export const STARTER_QUESTIONS: IReviewTemplateQuestions = {
	[ResponseKindEnum.SELF]: openQuestions({
		achievements: 'What are you most satisfied with in this period?',
		obstacles: 'What got in your way?',
		nextSteps: 'What would you like to work on or learn next?'
	}),
	[ResponseKindEnum.MANAGER]: openQuestions({
		strengths: 'What did they do especially well?',
		improvements: 'What should they do differently or improve?',
		support: 'How will you support them in the next period?'
	}),
	[ResponseKindEnum.PEER]: openQuestions({
		strengths: 'What do they do well when you work together?',
		improvements: 'What would make working together better?'
	})
};

/** The starter template, but for the scale, the focus areas and the criteria it is given. */
export const STARTER_TEMPLATE: Pick<
	IReviewTemplate,
	'name' | 'description' | 'questions' | 'responseKinds' | 'includeCompetencies'
> = {
	name: 'Standard review',
	description: 'A self review, a manager review and feedback from peers.',
	questions: STARTER_QUESTIONS,
	responseKinds: [ResponseKindEnum.SELF, ResponseKindEnum.MANAGER, ResponseKindEnum.PEER],
	includeCompetencies: false
};
