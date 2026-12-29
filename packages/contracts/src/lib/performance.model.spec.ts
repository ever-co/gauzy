import * as contracts from '../index';
import {
	FeedbackVisibilityEnum,
	GoalScoringEnum,
	GoalStateEnum,
	IPerformanceEventPayloads,
	IPerformanceMetricSource,
	IPerformanceScope,
	IPerformanceTemplates,
	IRatingCriterion,
	IRatingScale,
	IReview,
	IReviewCycle,
	IReviewFormulaValues,
	IReviewTemplate,
	IReviewTemplatePosition,
	KeyResultMetricEnum,
	KeyResultMetricStatusEnum,
	PERFORMANCE_EVENT_NAMES,
	PERFORMANCE_LIMITS,
	PeerNominatorEnum,
	PerformanceErrorCode,
	PerformanceEventName,
	REVIEW_FORMULA_VARIABLES,
	RatingCriterionKindEnum,
	ResponseKindEnum,
	ReviewCycleStatusEnum,
	ReviewStepEnum
} from './performance.model';
import { QuestionType } from './question-set.model';

const SCOPE: IPerformanceScope = {
	tenantId: '6f0b4c10-0000-4000-8000-000000000001',
	organizationId: '6f0b4c10-0000-4000-8000-000000000002'
};
const ANA = '6f0b4c10-0000-4000-8000-000000000003';
const BO = '6f0b4c10-0000-4000-8000-000000000004';
const RECORD = '6f0b4c10-0000-4000-8000-000000000005';
const POSITION = '6f0b4c10-0000-4000-8000-000000000006';
const SENIOR = '6f0b4c10-0000-4000-8000-000000000007';

/** One payload per event: a name without a payload, or a payload of the wrong shape, does not compile. */
const SAMPLE_EVENTS: { [Name in PerformanceEventName]: IPerformanceEventPayloads[Name] } = {
	'performance.cycle.launched': { cycleId: RECORD, status: ReviewCycleStatusEnum.ACTIVE, reviewCount: 12 },
	'performance.cycle.released': { cycleId: RECORD, status: ReviewCycleStatusEnum.RELEASED, reviewCount: 12 },
	'performance.cycle.closed': { cycleId: RECORD, status: ReviewCycleStatusEnum.CLOSED, reviewCount: 12 },
	'performance.review.step_changed': {
		reviewId: RECORD,
		cycleId: RECORD,
		employeeId: ANA,
		step: ReviewStepEnum.MANAGER,
		previousStep: ReviewStepEnum.FEEDBACK
	},
	'performance.review.acknowledged': {
		reviewId: RECORD,
		cycleId: RECORD,
		employeeId: ANA,
		step: ReviewStepEnum.ACKNOWLEDGED,
		previousStep: ReviewStepEnum.RELEASED
	},
	'performance.response.requested': {
		responseId: RECORD,
		reviewId: RECORD,
		employeeId: ANA,
		kind: ResponseKindEnum.PEER,
		reviewerEmployeeId: BO
	},
	'performance.response.submitted': {
		responseId: RECORD,
		reviewId: RECORD,
		employeeId: ANA,
		kind: ResponseKindEnum.PEER
	},
	'performance.response.declined': {
		responseId: RECORD,
		reviewId: RECORD,
		employeeId: ANA,
		kind: ResponseKindEnum.PEER,
		reviewerEmployeeId: BO
	},
	'performance.calibration.changed': { sessionId: RECORD, reviewId: RECORD, oldPoint: 4, newPoint: 3 },
	'performance.goal.progress_rolled_up': { goalId: RECORD, keyResultId: RECORD, progress: 62.5 },
	'performance.metric.refreshed': {
		metricId: RECORD,
		keyResultId: RECORD,
		kpiId: null,
		value: '1250.500000',
		status: KeyResultMetricStatusEnum.OK
	},
	'performance.feedback.given': {
		noteId: RECORD,
		giverEmployeeId: BO,
		receiverEmployeeId: ANA,
		visibility: FeedbackVisibilityEnum.MANAGER_ONLY
	}
};

const SCALE: IRatingScale = {
	...SCOPE,
	id: RECORD,
	name: 'Three points',
	points: [
		{ value: 1, label: 'Below' },
		{ value: 2, label: 'Meets', description: 'Does what the role asks for.' },
		{ value: 3, label: 'Above' }
	],
	bands: [
		{ min: 1, max: 1.5, point: 1 },
		{ min: 1.5, max: 2.5, point: 2 },
		{ min: 2.5, max: 3, point: 3 }
	],
	isDefault: true
};

const COMPETENCY: IRatingCriterion = {
	...SCOPE,
	id: RECORD,
	name: 'TypeScript',
	kind: RatingCriterionKindEnum.COMPETENCY,
	skillId: RECORD,
	examples: [{ point: 3, text: 'Reviews the code of others.' }]
};

const TEMPLATE: IReviewTemplate = {
	...SCOPE,
	id: RECORD,
	name: 'Engineers',
	scaleId: SCALE.id,
	focusAreas: [
		{ focusAreaId: RECORD, weight: 60 },
		{ focusAreaId: ANA, weight: 40 }
	],
	selfCriteria: [{ criterionId: RECORD, weight: PERFORMANCE_LIMITS.totalWeight }],
	reviewerCriteria: [{ criterionId: RECORD, weight: PERFORMANCE_LIMITS.totalWeight }],
	questions: {
		SELF: {
			version: 1,
			sections: [
				{
					key: 'self',
					questions: [{ key: 'proudOf', type: QuestionType.LONG_TEXT, labels: { en: 'What went well?' } }]
				}
			]
		}
	},
	responseKinds: [ResponseKindEnum.SELF, ResponseKindEnum.MANAGER],
	includeCompetencies: false,
	version: 1
};

describe('performance contracts', () => {
	it('are exported from the package', () => {
		expect(contracts.PERFORMANCE_EVENT_NAMES).toBe(PERFORMANCE_EVENT_NAMES);
		expect(contracts.RatingCriterionKindEnum).toBe(RatingCriterionKindEnum);
		expect(contracts.PERFORMANCE_TEMPLATES).toBe('PERFORMANCE_TEMPLATES');
	});

	it('give every event a payload', () => {
		expect(Object.keys(SAMPLE_EVENTS).sort()).toEqual(Object.values(PERFORMANCE_EVENT_NAMES).sort());
	});

	it('name each event and error code of the feature after it, once', () => {
		for (const name of Object.values(PERFORMANCE_EVENT_NAMES)) {
			expect(name).toMatch(/^performance\.[a-z]+\.[a-z_]+$/);
		}
		const codes = Object.values(PerformanceErrorCode);
		expect(codes.filter((code) => !/^PERFORMANCE_[A-Z0-9_]+$/.test(code))).toEqual([]);
		expect(new Set(codes).size).toBe(codes.length);
	});

	it('hold an enum value under its own name, as it is stored', () => {
		const enums = [
			GoalScoringEnum,
			GoalStateEnum,
			KeyResultMetricEnum,
			RatingCriterionKindEnum,
			ResponseKindEnum,
			ReviewCycleStatusEnum,
			ReviewStepEnum
		];
		for (const values of enums) {
			expect(Object.keys(values)).toEqual(Object.values(values));
		}
	});

	it('describe a review on a template, a cycle and the values its formula reads', () => {
		const cycle: IReviewCycle = {
			...SCOPE,
			name: '2027 H1',
			periodStart: '2027-01-01',
			periodEnd: '2027-06-30',
			steps: { selfReview: '2027-07-05', release: '2027-07-31' },
			goalScoring: GoalScoringEnum.PROGRESS,
			formula: '(goalScore + selfScore + feedbackScore) / 3',
			kindWeights: { MANAGER: 50, PEER: 30, UPWARD: 20 },
			peerRules: { nominatedBy: PeerNominatorEnum.EMPLOYEE, minimum: 2, maximum: 5, managerApproves: true },
			anonymous: true,
			minAnswers: 3,
			visibility: {
				finalPoint: true,
				scores: false,
				managerSummary: true,
				developmentAreas: true,
				responses: false
			},
			tolerance: 10,
			bonusMatrix: [
				{ point: 3, percentOfBasePay: '5' },
				{ point: 2, amount: '500', currency: 'EUR' }
			],
			status: ReviewCycleStatusEnum.DRAFT,
			version: 1
		};
		const review: Pick<IReview, 'cycleId' | 'employeeId' | 'goalScore' | 'templateSnapshot'> = {
			cycleId: RECORD,
			employeeId: ANA,
			goalScore: 2.4,
			templateSnapshot: {
				templateId: TEMPLATE.id,
				templateVersion: TEMPLATE.version,
				name: TEMPLATE.name,
				scale: SCALE,
				focusAreas: [{ focusAreaId: RECORD, weight: 100, name: 'Delivery' }],
				selfCriteria: [{ criterionId: RECORD, weight: 100, ...COMPETENCY }],
				reviewerCriteria: [],
				responseKinds: TEMPLATE.responseKinds
			}
		};
		const values: IReviewFormulaValues = {
			goalScore: review.goalScore,
			selfScore: 2,
			feedbackScore: null,
			managerScore: null,
			peerScore: null,
			upwardScore: null,
			competencyScore: null,
			employee: { tenureMonths: 14 },
			cycle: { name: cycle.name }
		};

		expect(Object.keys(values).slice(0, REVIEW_FORMULA_VARIABLES.length)).toEqual([...REVIEW_FORMULA_VARIABLES]);
		expect(PERFORMANCE_LIMITS.minScalePoints).toBeLessThanOrEqual(SCALE.points.length);
	});

	it('let a provider answer the template of a level before the one of the whole position', async () => {
		const defaults: IReviewTemplatePosition[] = [
			{ templateId: TEMPLATE.id, organizationPositionId: POSITION, matchKey: `${POSITION}:*` }
		];
		const templates: IPerformanceTemplates = {
			defaultFor: async ({ organizationPositionId, employeeLevelId }) => {
				const keys = [`${organizationPositionId}:${employeeLevelId}`, `${organizationPositionId}:*`];
				const match = keys.map((key) => defaults.find((entry) => entry.matchKey === key)).find(Boolean);
				return match ? TEMPLATE : null;
			},
			find: async (templateId) => (templateId === TEMPLATE.id ? TEMPLATE : null)
		};

		const level = { organizationPositionId: POSITION, employeeLevelId: SENIOR };
		await expect(templates.defaultFor(level, SCOPE)).resolves.toBe(TEMPLATE);
		await expect(templates.defaultFor({ organizationPositionId: SENIOR }, SCOPE)).resolves.toBeNull();
	});

	it('let a metric source answer an exact value, or none while its feature is off', async () => {
		const hours: IPerformanceMetricSource = {
			metrics: [KeyResultMetricEnum.TRACKED_HOURS],
			value: async ({ filter }) => (filter.employeeIds?.includes(ANA) ? '37.500000' : null)
		};
		const query = { metric: KeyResultMetricEnum.TRACKED_HOURS, from: '2027-01-01', to: '2027-03-31' };

		await expect(hours.value({ ...query, filter: { employeeIds: [ANA] } }, SCOPE)).resolves.toBe('37.500000');
		await expect(hours.value({ ...query, filter: {} }, SCOPE)).resolves.toBeNull();
	});
});
