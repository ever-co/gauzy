import { IBasePerTenantAndOrganizationEntityModel, ID, JsonData } from './base-entity.model';
import { IEmployee, IEmployeeLevel } from './employee.model';
import { IKPI } from './goal-settings.model';
import { IGoal, IKeyResult } from './goals.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IOrganizationPosition } from './organization-positions.model';
import { IQuestionSetAnswers, IQuestionSetDefinition } from './question-set.model';
import { ISkill } from './skill-entity.model';

/**
 * Performance management: focus areas, rating criteria and rating scales, review templates, what goals and key results
 * carry beside their core record, review cycles with their reviews and responses, calibration, continuous feedback,
 * development areas and bonus proposals.
 *
 * Goals, key results and indicators stay core records; these shapes only add what they lack. Recognitions, one-to-one
 * meetings, skill proficiencies, learning and pay belong to other features, reached through the ports below.
 *
 * Calendar dates travel as `YYYY-MM-DD` strings, scores as numbers with up to four decimals and amounts of money as
 * exact decimals.
 */

/** The limits the setup records keep, checked by the forms and the server alike. */
export const PERFORMANCE_LIMITS = {
	maxNameLength: 120,
	maxDescriptionLength: 2000,
	minScalePoints: 3,
	maxScalePoints: 10,
	/** The lowest and highest value a scale point may have. */
	minPointValue: 0,
	maxPointValue: 100,
	maxPointLabelLength: 120,
	maxPointDescriptionLength: 500,
	/** One behavior example for each point a scale can have. */
	maxExamples: 10,
	maxExampleLength: 500,
	/** The digits after the point a score and the limit of a band keep. */
	scoreDecimals: 4,
	/** What the weights of the focus areas, and of each list of criteria, of a template add up to. */
	totalWeight: 100
} as const;

/** The organization a performance record belongs to. */
export interface IPerformanceScope {
	tenantId: ID;
	organizationId: ID;
}

// ------------------------------------------------------------------ enums

export enum RatingCriterionKindEnum {
	GENERAL = 'GENERAL',
	/** Rates a skill, on the proficiency scale from 1 to 5. */
	COMPETENCY = 'COMPETENCY',
	/** Rates how someone lives a value of the organization. */
	VALUE = 'VALUE'
}

/** What keeps a focus area, a criterion or a scale from being deleted. */
export enum PerformanceSetupUseEnum {
	REVIEW_TEMPLATE = 'REVIEW_TEMPLATE',
	GOAL = 'GOAL'
}

/** What became of a setup record somebody asked to delete. */
export enum PerformanceSetupRemovalEnum {
	DELETED = 'DELETED',
	/** It is in use: it stays with what uses it, and is no longer offered. */
	DEACTIVATED = 'DEACTIVATED'
}

export enum GoalStateEnum {
	NOT_STARTED = 'NOT_STARTED',
	IN_PROGRESS = 'IN_PROGRESS',
	DONE = 'DONE',
	/** Set by hand, as is `CLOSED`; the others follow the progress. */
	ARCHIVED = 'ARCHIVED',
	CLOSED = 'CLOSED'
}

/** How a key result takes its progress from the goals aligned to it. */
export enum KeyResultRollupModeEnum {
	AVERAGE = 'AVERAGE',
	/** The average by the weight of each goal. */
	WEIGHTED = 'WEIGHTED'
}

/** The measure of tracked work a key result or an indicator follows. */
export enum KeyResultMetricEnum {
	TRACKED_HOURS = 'TRACKED_HOURS',
	TASKS_DONE = 'TASKS_DONE',
	DEALS_WON_COUNT = 'DEALS_WON_COUNT',
	DEALS_WON_AMOUNT = 'DEALS_WON_AMOUNT',
	INVOICED = 'INVOICED',
	PAID = 'PAID',
	/** A measure of a report definition. */
	REPORT_MEASURE = 'REPORT_MEASURE'
}

export enum KeyResultMetricStatusEnum {
	OK = 'OK',
	/** The feature that holds the figures is not loaded or not switched on; the last value stays. */
	SOURCE_UNAVAILABLE = 'SOURCE_UNAVAILABLE',
	ERROR = 'ERROR'
}

export enum ReviewCycleStatusEnum {
	DRAFT = 'DRAFT',
	ACTIVE = 'ACTIVE',
	CALIBRATING = 'CALIBRATING',
	RELEASED = 'RELEASED',
	/** All scores are frozen, and nothing is added any more. */
	CLOSED = 'CLOSED'
}

/** Where the score of a focus area comes from. */
export enum GoalScoringEnum {
	/** The progress of the goals in the focus area. */
	PROGRESS = 'PROGRESS',
	/** The rating the manager gives the focus area. */
	MANUAL = 'MANUAL'
}

export enum ReviewParticipantStatusEnum {
	SELECTED = 'SELECTED',
	/** Taken out of the cycle, with a reason. */
	REMOVED = 'REMOVED'
}

export enum ReviewStepEnum {
	NOT_STARTED = 'NOT_STARTED',
	SELF = 'SELF',
	NOMINATION = 'NOMINATION',
	FEEDBACK = 'FEEDBACK',
	MANAGER = 'MANAGER',
	CALIBRATION = 'CALIBRATION',
	RELEASED = 'RELEASED',
	ACKNOWLEDGED = 'ACKNOWLEDGED',
	/** The employee's work ended during the cycle: the review counts in no average. */
	INCOMPLETE = 'INCOMPLETE',
	CLOSED = 'CLOSED'
}

/** Whose view of the employee a response holds. */
export enum ResponseKindEnum {
	SELF = 'SELF',
	MANAGER = 'MANAGER',
	PEER = 'PEER',
	/** By someone who reports to the employee. */
	UPWARD = 'UPWARD'
}

export enum ResponseStatusEnum {
	/** Proposed by the employee and not yet approved by the manager. */
	NOMINATED = 'NOMINATED',
	REQUESTED = 'REQUESTED',
	DECLINED = 'DECLINED',
	IN_PROGRESS = 'IN_PROGRESS',
	SUBMITTED = 'SUBMITTED',
	WITHDRAWN = 'WITHDRAWN'
}

export enum ReviewPotentialEnum {
	LOW = 'LOW',
	MEDIUM = 'MEDIUM',
	HIGH = 'HIGH'
}

/** Who names the peers an employee is reviewed by. */
export enum PeerNominatorEnum {
	EMPLOYEE = 'EMPLOYEE',
	MANAGER = 'MANAGER'
}

export enum DevelopmentAreaStatusEnum {
	OPEN = 'OPEN',
	IN_PROGRESS = 'IN_PROGRESS',
	DONE = 'DONE',
	CANCELLED = 'CANCELLED'
}

export enum CalibrationSessionStatusEnum {
	PLANNED = 'PLANNED',
	OPEN = 'OPEN',
	CLOSED = 'CLOSED'
}

/** The kinds of feedback note. Praise is a recognition and is kept with the recognitions. */
export enum FeedbackKindEnum {
	SUGGESTION = 'SUGGESTION',
	NOTE = 'NOTE'
}

export enum FeedbackVisibilityEnum {
	RECEIVER_AND_MANAGER = 'RECEIVER_AND_MANAGER',
	MANAGER_ONLY = 'MANAGER_ONLY'
}

export enum FeedbackRequestStatusEnum {
	OPEN = 'OPEN',
	ANSWERED = 'ANSWERED',
	CANCELLED = 'CANCELLED'
}

export enum BonusProposalStatusEnum {
	PROPOSED = 'PROPOSED',
	AWAITING_APPROVAL = 'AWAITING_APPROVAL',
	APPROVED = 'APPROVED',
	REJECTED = 'REJECTED',
	/** Handed over to payroll. */
	SENT = 'SENT',
	CANCELLED = 'CANCELLED'
}

/** The codes a refused performance request names in the `code` of its answer. */
export enum PerformanceErrorCode {
	/** Another live record of the organization has the name. */
	NAME_TAKEN = 'PERFORMANCE_NAME_TAKEN',
	/** The points of a scale are too few, too many, repeated or without a label. */
	SCALE_POINTS_INVALID = 'PERFORMANCE_SCALE_POINTS_INVALID',
	/** The bands of a scale leave a gap, overlap, miss a point's range or name a point the scale lacks. */
	SCALE_BANDS_INVALID = 'PERFORMANCE_SCALE_BANDS_INVALID',
	/** The default scale is deleted, deactivated or unset without another one taking its place. */
	DEFAULT_SCALE_REQUIRED = 'PERFORMANCE_DEFAULT_SCALE_REQUIRED',
	/** An inactive scale is made the default. */
	DEFAULT_SCALE_INACTIVE = 'PERFORMANCE_DEFAULT_SCALE_INACTIVE',
	/** A competency names no skill, or a skill the organization does not have. */
	CRITERION_SKILL_REQUIRED = 'PERFORMANCE_CRITERION_SKILL_REQUIRED',
	/** A criterion that is no competency names a skill. */
	CRITERION_SKILL_UNEXPECTED = 'PERFORMANCE_CRITERION_SKILL_UNEXPECTED',
	/** Two behavior examples of a criterion are for the same point. */
	CRITERION_EXAMPLES_INVALID = 'PERFORMANCE_CRITERION_EXAMPLES_INVALID',
	WEIGHTS_NOT_100 = 'PERFORMANCE_WEIGHTS_NOT_100',
	FORMULA_INVALID = 'PERFORMANCE_FORMULA_INVALID',
	SCORING_LOCKED = 'PERFORMANCE_SCORING_LOCKED',
	CYCLE_CLOSED = 'PERFORMANCE_CYCLE_CLOSED',
	SELF_FEEDBACK = 'PERFORMANCE_SELF_FEEDBACK',
	/** Only while the organization requires strict alignment. */
	ALIGNMENT_CYCLE = 'PERFORMANCE_ALIGNMENT_CYCLE',
	REVIEWS_OPEN = 'PERFORMANCE_REVIEWS_OPEN',
	ONE_ON_ONES_UNAVAILABLE = 'PERFORMANCE_ONE_ON_ONES_UNAVAILABLE'
}

// ------------------------------------------------------------------ focus areas, criteria and scales

/** An area of work a template weights and goals belong to. */
export interface IFocusArea extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	description?: string | null;
}

export interface IFocusAreaCreateInput {
	organizationId?: ID;
	name: string;
	description?: string | null;
	/** An inactive focus area stays where it is used and is no longer offered. */
	isActive?: boolean;
}

export type IFocusAreaUpdateInput = Partial<IFocusAreaCreateInput>;

/** The behavior a point stands for, such as "Finishes most tasks on time" for point 3. */
export interface IRatingCriterionExample {
	/** The value of the scale point. */
	point: number;
	text: string;
}

/** What self, manager and peer responses rate. */
export interface IRatingCriterion extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	description?: string | null;
	kind: RatingCriterionKindEnum;
	skill?: ISkill | null;
	/** The skill a competency rates; none for the other kinds. */
	skillId?: ID | null;
	examples?: IRatingCriterionExample[] | null;
}

export interface IRatingCriterionCreateInput {
	organizationId?: ID;
	name: string;
	description?: string | null;
	/** General when left out. */
	kind?: RatingCriterionKindEnum;
	skillId?: ID | null;
	examples?: IRatingCriterionExample[] | null;
	isActive?: boolean;
}

export type IRatingCriterionUpdateInput = Partial<IRatingCriterionCreateInput>;

export interface IRatingScalePoint {
	/** A whole number, unique on the scale. */
	value: number;
	label: string;
	description?: string | null;
}

/**
 * The scores that propose a point: from `min`, included, to `max`, left out except in the last band. A score below the
 * first band takes its point, and one above the last band the last one's.
 */
export interface IRatingScaleBand {
	min: number;
	max: number;
	/** The value of the scale point. */
	point: number;
}

export interface IRatingScale extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	/** Lowest first. */
	points: IRatingScalePoint[];
	/** Lowest first, each starting where the one before ends. */
	bands: IRatingScaleBand[];
	/** One scale of an organization is the default, the one new templates start with. */
	isDefault: boolean;
}

export interface IRatingScaleCreateInput {
	organizationId?: ID;
	name: string;
	points: IRatingScalePoint[];
	/** Left out, each point gets the scores nearest to it. */
	bands?: IRatingScaleBand[];
	/** The first scale of an organization is its default either way. */
	isDefault?: boolean;
	isActive?: boolean;
}

export type IRatingScaleUpdateInput = Partial<IRatingScaleCreateInput>;

/** What the setup lists are filtered by. */
export interface IPerformanceSetupFindInput {
	/** The caller's current organization when left out. */
	organizationId?: ID;
	/** Only the active records, or only the inactive ones; both when left out. */
	isActive?: boolean;
}

/** How many records of one kind use a setup record. */
export interface IPerformanceSetupUse {
	kind: PerformanceSetupUseEnum;
	count: number;
}

/** The answer to deleting a focus area, a criterion or a scale. */
export interface IPerformanceSetupRemoval {
	id: ID;
	outcome: PerformanceSetupRemovalEnum;
	/** What uses the record; empty when it was deleted. */
	usedBy: IPerformanceSetupUse[];
}

// ------------------------------------------------------------------ review templates

export interface IWeightedFocusArea {
	focusAreaId: ID;
	/** A share of 100. */
	weight: number;
}

export interface IWeightedCriterion {
	criterionId: ID;
	/** A share of 100. */
	weight: number;
}

/** The open questions of a template, one question set per kind of response that asks any. */
export type IReviewTemplateQuestions = Partial<Record<ResponseKindEnum, IQuestionSetDefinition>>;

/** What a review is made of. A review keeps a copy, so a later change of the template never changes it. */
export interface IReviewTemplate extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	description?: string | null;
	scale?: IRatingScale;
	scaleId: ID;
	focusAreas: IWeightedFocusArea[];
	selfCriteria: IWeightedCriterion[];
	/** What managers, peers and reports rate. */
	reviewerCriteria: IWeightedCriterion[];
	questions?: IReviewTemplateQuestions | null;
	/** The kinds of response a review on this template asks for. */
	responseKinds: ResponseKindEnum[];
	/** Also rate the skills the employee's position requires. */
	includeCompetencies: boolean;
	version: number;
}

/** The template a position, or one level within it, is reviewed on by default. */
export interface IReviewTemplatePosition extends IBasePerTenantAndOrganizationEntityModel {
	template?: IReviewTemplate;
	templateId: ID;
	organizationPosition?: IOrganizationPosition;
	organizationPositionId: ID;
	employeeLevel?: IEmployeeLevel | null;
	/** The level the default is for; none for every level of the position. */
	employeeLevelId?: ID | null;
	/** `<position>:<level>`, or `<position>:*` for every level: one template per match. */
	matchKey: string;
}

/** The template as a review was created with it, with the names and the scale of that moment. */
export interface IReviewTemplateSnapshot {
	templateId: ID;
	templateVersion: number;
	name: string;
	scale: Pick<IRatingScale, 'name' | 'points' | 'bands'>;
	focusAreas: Array<IWeightedFocusArea & { name: string }>;
	selfCriteria: IReviewTemplateSnapshotCriterion[];
	reviewerCriteria: IReviewTemplateSnapshotCriterion[];
	questions?: IReviewTemplateQuestions | null;
	responseKinds: ResponseKindEnum[];
}

export type IReviewTemplateSnapshotCriterion = IWeightedCriterion &
	Pick<IRatingCriterion, 'name' | 'description' | 'kind' | 'skillId' | 'examples'>;

// ------------------------------------------------------------------ goals and key results

/** What a goal carries for performance management, beside its core record. It goes away with the goal. */
export interface IGoalPerformance extends IBasePerTenantAndOrganizationEntityModel {
	goal?: IGoal;
	goalId: ID;
	focusArea?: IFocusArea | null;
	focusAreaId?: ID | null;
	/** The review cycle the goal counts in. */
	reviewCycleId?: ID | null;
	state: GoalStateEnum;
	/** The start of the goal's time frame when none is set. The end is the goal's own deadline. */
	startDate?: string | null;
	/** The goal is its own ancestor through its alignments, which roll-up therefore leaves out. */
	inAlignmentCycle: boolean;
}

/** Makes a key result follow the goals aligned to it. It goes away with the key result. */
export interface IKeyResultRollup extends IBasePerTenantAndOrganizationEntityModel {
	keyResult?: IKeyResult;
	keyResultId: ID;
	mode: KeyResultRollupModeEnum;
	lastComputedAt?: Date | null;
}

/** Whose work, and which work, a metric counts. */
export interface IKeyResultMetricFilter {
	employeeIds?: ID[];
	teamIds?: ID[];
	projectIds?: ID[];
	taskIds?: ID[];
	sprintIds?: ID[];
	tagIds?: ID[];
	pipelineIds?: ID[];
	billableOnly?: boolean;
	currency?: CurrencyCode;
	/** The filters of a report measure. */
	report?: Record<string, unknown>;
}

/** Makes a key result, or an indicator, follow a measure of tracked work. It goes away with what it is bound to. */
export interface IKeyResultMetric extends IBasePerTenantAndOrganizationEntityModel {
	keyResult?: IKeyResult | null;
	/** The key result the metric moves, or none when it moves an indicator. */
	keyResultId?: ID | null;
	kpi?: IKPI | null;
	kpiId?: ID | null;
	metric: KeyResultMetricEnum;
	filter?: IKeyResultMetricFilter | null;
	/** The report and its measure, for {@link KeyResultMetricEnum.REPORT_MEASURE}. */
	reportDefinitionKey?: string | null;
	measureKey?: string | null;
	/** The time frame of the goal when no dates are set. */
	fromDate?: string | null;
	toDate?: string | null;
	/** An exact decimal, since it may be an amount of money. */
	lastValue?: DecimalString | null;
	lastRefreshedAt?: Date | null;
	status: KeyResultMetricStatusEnum;
	error?: string | null;
}

/** One goal of the alignment tree. */
export interface IGoalTreeNode {
	goalId: ID;
	name: string;
	level: string;
	ownerEmployeeId?: ID | null;
	ownerTeamId?: ID | null;
	/** From 0 to 100, as the goal pages show it. */
	progress: number;
	state: GoalStateEnum;
	focusAreaId?: ID | null;
	reviewCycleId?: ID | null;
	inAlignmentCycle: boolean;
	hasChildren: boolean;
}

// ------------------------------------------------------------------ cycles

/** The day each step of a cycle is due; a step without a day has none. */
export interface IReviewCycleSteps {
	selfReview?: string | null;
	nominations?: string | null;
	feedback?: string | null;
	managerReview?: string | null;
	calibration?: string | null;
	release?: string | null;
}

/** How much each kind of response counts in the feedback score; shared out again over the kinds a review has. */
export type IReviewKindWeights = Partial<Record<Exclude<ResponseKindEnum, ResponseKindEnum.SELF>, number>>;

export interface IReviewPeerRules {
	nominatedBy: PeerNominatorEnum;
	minimum: number;
	maximum: number;
	managerApproves: boolean;
}

/** What an employee sees of the released review. */
export interface IReviewVisibility {
	finalPoint: boolean;
	scores: boolean;
	managerSummary: boolean;
	developmentAreas: boolean;
	responses: boolean;
}

/** The share of reviews, in percent, a point is expected to have. */
export interface IDistributionGuidance {
	point: number;
	percent: number;
}

/** The bonus a final point proposes: a percentage of the base pay, or an amount. */
export type IBonusMatrixRow =
	| { point: number; percentOfBasePay: DecimalString }
	| { point: number; amount: DecimalString; currency: CurrencyCode };

export interface IReviewCycle extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	periodStart: string;
	periodEnd: string;
	steps: IReviewCycleSteps;
	goalScoring: GoalScoringEnum;
	/** The final score as a formula over {@link REVIEW_FORMULA_VARIABLES}; the average of three scores when empty. */
	formula?: string | null;
	kindWeights: IReviewKindWeights;
	peerRules: IReviewPeerRules;
	/** The employee reads the answers of peers and reports without their names. */
	anonymous: boolean;
	/** The fewest answers of a kind before an anonymous cycle shows any of them. */
	minAnswers: number;
	visibility: IReviewVisibility;
	distributionGuidance?: IDistributionGuidance[] | null;
	/** How many percentage points a distribution may differ from the guidance without a warning. */
	tolerance: number;
	bonusMatrix?: IBonusMatrixRow[] | null;
	goalTimeFrameId?: ID | null;
	status: ReviewCycleStatusEnum;
	launchedAt?: Date | null;
	releasedAt?: Date | null;
	closedAt?: Date | null;
	version: number;
}

export interface IReviewParticipant extends IBasePerTenantAndOrganizationEntityModel {
	cycle?: IReviewCycle;
	cycleId: ID;
	employee?: IEmployee;
	employeeId: ID;
	/** None while the employee's position has no template and nobody has chosen one. */
	templateId?: ID | null;
	managerEmployeeId?: ID | null;
	status: ReviewParticipantStatusEnum;
	reason?: string | null;
}

/** Counts and gaps of a running cycle. */
export interface IReviewCycleProgress {
	cycleId: ID;
	reviewsByStep: Partial<Record<ReviewStepEnum, number>>;
	overdueReviewIds: ID[];
	employeeIdsWithoutGoals: ID[];
	employeeIdsWithoutFeedback: ID[];
	employeeIdsWithoutManager: ID[];
}

// ------------------------------------------------------------------ reviews and scores

/** The scores of a review, on the points of its scale; one that cannot be computed yet is null. */
export interface IReviewScores {
	goalScore: number | null;
	selfScore: number | null;
	/** The manager, peer and upward scores together, by the weights of the cycle. */
	feedbackScore: number | null;
	managerScore: number | null;
	peerScore: number | null;
	upwardScore: number | null;
	competencyScore: number | null;
	finalScore: number | null;
}

export interface IReview extends IBasePerTenantAndOrganizationEntityModel, IReviewScores {
	cycle?: IReviewCycle;
	cycleId: ID;
	participantId: ID;
	employee?: IEmployee;
	employeeId: ID;
	managerEmployeeId?: ID | null;
	templateSnapshot: IReviewTemplateSnapshot;
	step: ReviewStepEnum;
	/** Why the final score cannot be computed, for example a formula that divides by zero for this review. */
	scoreError?: string | null;
	/** The point the bands of the scale give the final score. */
	proposedPoint?: number | null;
	/** The point the manager proposes. */
	managerPoint?: number | null;
	/** The point that counts, after calibration. */
	finalPoint?: number | null;
	potential?: ReviewPotentialEnum | null;
	summary?: string | null;
	strengths?: string | null;
	goalScoreFrozenAt?: Date | null;
	releasedAt?: Date | null;
	acknowledgedAt?: Date | null;
	employeeComment?: string | null;
	version: number;
}

/** What one focus area adds to the goal score. */
export interface IReviewFocusAreaScore extends IBasePerTenantAndOrganizationEntityModel {
	reviewId: ID;
	focusAreaId: ID;
	weight: number;
	/** The average progress of its goals, each capped at 100; null without a goal. */
	completion?: number | null;
	manualRating?: number | null;
	score?: number | null;
}

export interface IReviewResponse extends IBasePerTenantAndOrganizationEntityModel {
	reviewId: ID;
	/** Left out of what the employee reads in an anonymous cycle. */
	reviewerEmployeeId?: ID;
	kind: ResponseKindEnum;
	status: ResponseStatusEnum;
	nominatedByEmployeeId?: ID | null;
	approvedByEmployeeId?: ID | null;
	declineReason?: string | null;
	answers?: IQuestionSetAnswers | null;
	comments?: string | null;
	score?: number | null;
	submittedAt?: Date | null;
	lockedAt?: Date | null;
	version: number;
}

export interface IReviewRating extends IBasePerTenantAndOrganizationEntityModel {
	responseId: ID;
	criterionId: ID;
	/** On the scale of the review, or from 1 to 5 for a competency. */
	rating: number;
	comment?: string | null;
}

/**
 * What the score formula of a cycle may use: the scores of the review by name, the fields of its employee under
 * `employee` and those of its cycle under `cycle`, custom fields included.
 */
export const REVIEW_FORMULA_VARIABLES = [
	'goalScore',
	'selfScore',
	'feedbackScore',
	'managerScore',
	'peerScore',
	'upwardScore',
	'competencyScore'
] as const;

export type ReviewFormulaVariable = (typeof REVIEW_FORMULA_VARIABLES)[number];

/** The values a score formula is evaluated with. */
export type IReviewFormulaValues = Record<ReviewFormulaVariable, number | null> & {
	employee: Record<string, unknown>;
	cycle: Record<string, unknown>;
};

// ------------------------------------------------------------------ evidence

/** Where a piece of evidence, or a statement of the assistant, comes from. */
export interface IReviewEvidenceSource {
	/** The type of the record, for example `goal` or `feedback_note`. */
	recordType: string;
	recordId: ID;
	label?: string;
}

/** What a review rests on, gathered for its period and read-only. */
export interface IReviewEvidence {
	reviewId: ID;
	goals: Array<{ goalId: ID; name: string; focusAreaId: ID | null; progress: number; state: GoalStateEnum }>;
	feedback: Array<{ noteId: ID; kind: FeedbackKindEnum; text: string; givenAt: Date; giverEmployeeId?: ID }>;
	recognitions: IPerformanceRecognition[];
	/** What the manager and the employee noted together in their one-to-ones. */
	meetingNotes: IPerformanceMeetingNote[];
	tasksDone: number;
	trackedHours: number;
}

// ------------------------------------------------------------------ development, calibration and bonus

export interface IDevelopmentAction {
	text: string;
	dueDate?: string | null;
	done: boolean;
}

export interface IDevelopmentArea extends IBasePerTenantAndOrganizationEntityModel {
	/** The review that named it, if any. */
	reviewId?: ID | null;
	employeeId: ID;
	title: string;
	actions: IDevelopmentAction[];
	dueDate?: string | null;
	/** The assignment of a course or learning path. */
	learningRef?: string | null;
	status: DevelopmentAreaStatusEnum;
}

/** The reviews of a cycle a session looks at: every one that fits all the filters given. */
export interface ICalibrationScope {
	departmentIds?: ID[];
	managerEmployeeIds?: ID[];
	organizationPositionIds?: ID[];
	reviewIds?: ID[];
}

export interface ICalibrationSession extends IBasePerTenantAndOrganizationEntityModel {
	cycleId: ID;
	name: string;
	facilitatorEmployeeId: ID;
	scope: ICalibrationScope;
	status: CalibrationSessionStatusEnum;
	heldAt?: Date | null;
}

/** One change of a final point. The computed scores never change, and a change is never edited. */
export interface ICalibrationChange extends IBasePerTenantAndOrganizationEntityModel {
	sessionId: ID;
	reviewId: ID;
	oldPoint?: number | null;
	newPoint: number;
	reason: string;
	changedByUserId: ID;
	at: Date;
}

export interface IBonusProposal extends IBasePerTenantAndOrganizationEntityModel {
	reviewId: ID;
	employeeId: ID;
	/** The row of the matrix and the pay the amount was worked out from. */
	basis: IBonusMatrixRow & { basePay?: DecimalString };
	amount: DecimalString;
	currency: CurrencyCode;
	status: BonusProposalStatusEnum;
	approvalRef?: ID | null;
	payrollRef?: string | null;
}

// ------------------------------------------------------------------ continuous feedback and one-to-ones

export interface IFeedbackNote extends IBasePerTenantAndOrganizationEntityModel {
	giverEmployeeId: ID;
	receiverEmployeeId: ID;
	kind: FeedbackKindEnum;
	visibility: FeedbackVisibilityEnum;
	text: string;
	/** The goal, task or project the note is about. */
	recordType?: string | null;
	recordId?: ID | null;
	/** The request the note answers. */
	requestId?: ID | null;
}

export interface IFeedbackRequest extends IBasePerTenantAndOrganizationEntityModel {
	requesterEmployeeId: ID;
	aboutEmployeeId: ID;
	topic: string;
	/** The employees asked. */
	recipients: ID[];
	dueDate?: string | null;
	status: FeedbackRequestStatusEnum;
}

/** A private note on one meeting of a one-to-one series, read by its author only. */
export interface IOneOnOneNote extends IBasePerTenantAndOrganizationEntityModel {
	/** The calendar event of the series, and the start of the meeting. */
	eventId: ID;
	occurrenceStartAt: Date;
	authorEmployeeId: ID;
	text: string;
	version: number;
}

// ------------------------------------------------------------------ assistant

/** A sentence of a drafted summary with what it rests on. */
export interface IReviewDraftStatement {
	text: string;
	sources: IReviewEvidenceSource[];
}

export enum ReviewWordingFlagEnum {
	/** About the person rather than what they did. */
	PERSONALITY = 'PERSONALITY',
	GENDERED = 'GENDERED',
	AGE_RELATED = 'AGE_RELATED',
	/** Praise without an example. */
	VAGUE_PRAISE = 'VAGUE_PRAISE'
}

/** Wording that may carry bias, with a suggestion. */
export interface IReviewWordingFlag {
	kind: ReviewWordingFlagEnum;
	quote: string;
	suggestion: string;
}

/** A draft never sets or changes a rating. */
export interface IReviewAssistantDraft extends IBasePerTenantAndOrganizationEntityModel {
	reviewId: ID;
	requestedByUserId: ID;
	/** The run that wrote it, which holds the provider, the model and the usage. */
	aiRunId?: ID | null;
	/** Tells whether the evidence has changed since. */
	evidenceHash: string;
	statements: IReviewDraftStatement[];
	flags: IReviewWordingFlag[];
}

// ------------------------------------------------------------------ events

/** The events the feature publishes on the event outbox. */
export const PERFORMANCE_EVENT_NAMES = {
	CYCLE_LAUNCHED: 'performance.cycle.launched',
	CYCLE_RELEASED: 'performance.cycle.released',
	CYCLE_CLOSED: 'performance.cycle.closed',
	REVIEW_STEP_CHANGED: 'performance.review.step_changed',
	REVIEW_ACKNOWLEDGED: 'performance.review.acknowledged',
	RESPONSE_REQUESTED: 'performance.response.requested',
	RESPONSE_SUBMITTED: 'performance.response.submitted',
	RESPONSE_DECLINED: 'performance.response.declined',
	CALIBRATION_CHANGED: 'performance.calibration.changed',
	GOAL_PROGRESS_ROLLED_UP: 'performance.goal.progress_rolled_up',
	METRIC_REFRESHED: 'performance.metric.refreshed',
	FEEDBACK_GIVEN: 'performance.feedback.given'
} as const;

export type PerformanceEventName = (typeof PERFORMANCE_EVENT_NAMES)[keyof typeof PERFORMANCE_EVENT_NAMES];

export interface IReviewCycleEvent {
	cycleId: ID;
	status: ReviewCycleStatusEnum;
	reviewCount: number;
}

export interface IReviewEvent {
	reviewId: ID;
	cycleId: ID;
	employeeId: ID;
	step: ReviewStepEnum;
	previousStep: ReviewStepEnum;
}

/** The reviewer of an anonymous cycle is left out. */
export interface IReviewResponseEvent {
	responseId: ID;
	reviewId: ID;
	employeeId: ID;
	kind: ResponseKindEnum;
	reviewerEmployeeId?: ID;
}

export interface ICalibrationChangedEvent {
	sessionId: ID;
	reviewId: ID;
	oldPoint: number | null;
	newPoint: number;
}

export interface IGoalProgressRolledUpEvent {
	goalId: ID;
	keyResultId: ID;
	progress: number;
}

export interface IMetricRefreshedEvent {
	metricId: ID;
	keyResultId: ID | null;
	kpiId: ID | null;
	value: DecimalString | null;
	status: KeyResultMetricStatusEnum;
}

/** Without the text, which only its readers may see. */
export interface IFeedbackGivenEvent {
	noteId: ID;
	giverEmployeeId: ID;
	receiverEmployeeId: ID;
	visibility: FeedbackVisibilityEnum;
}

/** The payload of each event, by its name. */
export interface IPerformanceEventPayloads {
	[PERFORMANCE_EVENT_NAMES.CYCLE_LAUNCHED]: IReviewCycleEvent;
	[PERFORMANCE_EVENT_NAMES.CYCLE_RELEASED]: IReviewCycleEvent;
	[PERFORMANCE_EVENT_NAMES.CYCLE_CLOSED]: IReviewCycleEvent;
	[PERFORMANCE_EVENT_NAMES.REVIEW_STEP_CHANGED]: IReviewEvent;
	[PERFORMANCE_EVENT_NAMES.REVIEW_ACKNOWLEDGED]: IReviewEvent;
	[PERFORMANCE_EVENT_NAMES.RESPONSE_REQUESTED]: IReviewResponseEvent;
	[PERFORMANCE_EVENT_NAMES.RESPONSE_SUBMITTED]: IReviewResponseEvent;
	[PERFORMANCE_EVENT_NAMES.RESPONSE_DECLINED]: IReviewResponseEvent;
	[PERFORMANCE_EVENT_NAMES.CALIBRATION_CHANGED]: ICalibrationChangedEvent;
	[PERFORMANCE_EVENT_NAMES.GOAL_PROGRESS_ROLLED_UP]: IGoalProgressRolledUpEvent;
	[PERFORMANCE_EVENT_NAMES.METRIC_REFRESHED]: IMetricRefreshedEvent;
	[PERFORMANCE_EVENT_NAMES.FEEDBACK_GIVEN]: IFeedbackGivenEvent;
}

// ------------------------------------------------------------------ port this feature provides

/** Injection token of {@link IPerformanceTemplates}. */
export const PERFORMANCE_TEMPLATES = 'PERFORMANCE_TEMPLATES';

/** The review templates, as the page of a position and the review of a newcomer read them. */
export interface IPerformanceTemplates {
	/** @returns The template of the position's level, else the one of the whole position, else null. */
	defaultFor(
		position: { organizationPositionId: ID; employeeLevelId?: ID | null },
		scope: IPerformanceScope
	): Promise<IReviewTemplate | null>;
	find(templateId: ID, scope: IPerformanceScope): Promise<IReviewTemplate | null>;
}

// ------------------------------------------------------------------ ports other features provide

/** Injection token of {@link IPerformanceLearning}; unbound, no learning can be assigned from a review. */
export const PERFORMANCE_LEARNING = 'PERFORMANCE_LEARNING';

export interface IPerformanceLearningOffer {
	/** A course or a learning path. */
	ref: string;
	title: string;
}

export interface IPerformanceLearningProgress {
	learningRef: string;
	title: string;
	/** From 0 to 100. */
	progress: number;
	completedAt: Date | null;
}

export interface IPerformanceLearning {
	search(text: string, scope: IPerformanceScope): Promise<IPerformanceLearningOffer[]>;
	/** @returns The assignment, kept on the development area. */
	assign(
		input: { offerRef: string; employeeId: ID; dueDate?: string | null },
		scope: IPerformanceScope
	): Promise<{ learningRef: string }>;
	progress(learningRefs: string[], scope: IPerformanceScope): Promise<IPerformanceLearningProgress[]>;
}

/** Injection token of {@link IPerformanceSkillRatings}; unbound, the ratings of competencies stay on the review. */
export const PERFORMANCE_SKILL_RATINGS = 'PERFORMANCE_SKILL_RATINGS';

export interface IPerformanceSkillRatings {
	/** The skills a position asks for, each with the least proficiency it accepts, from 1 to 5. */
	requiredSkills(
		organizationPositionId: ID,
		scope: IPerformanceScope
	): Promise<Array<{ skillId: ID; name: string; minProficiency: number }>>;
	/** Records the manager's ratings of a released review, from 1 to 5; asked again for a review, it adds nothing. */
	record(
		input: {
			reviewId: ID;
			employeeId: ID;
			evaluatorEmployeeId: ID;
			evaluatedOn: string;
			ratings: Array<{ skillId: ID; proficiency: number }>;
		},
		scope: IPerformanceScope
	): Promise<void>;
}

/** Injection token of {@link IPerformanceRecognitions}; unbound, praise is not offered. */
export const PERFORMANCE_RECOGNITIONS = 'PERFORMANCE_RECOGNITIONS';

export interface IPerformanceRecognition {
	recognitionId: ID;
	giverEmployeeId: ID | null;
	text: string;
	givenAt: Date;
}

export interface IPerformanceRecognitions {
	received(
		employeeId: ID,
		period: { from: string; to: string },
		scope: IPerformanceScope
	): Promise<IPerformanceRecognition[]>;
	praise(
		input: {
			giverEmployeeId: ID;
			receiverEmployeeId: ID;
			text: string;
			about?: { recordType: string; recordId: ID };
		},
		scope: IPerformanceScope
	): Promise<{ recognitionId: ID }>;
}

/** Injection token of {@link IPerformanceCalendar}; unbound, one-to-ones are hidden. */
export const PERFORMANCE_CALENDAR = 'PERFORMANCE_CALENDAR';

/** A one-to-one series of a manager and a report. */
export interface IPerformanceMeetingSeriesInput {
	title: string;
	managerEmployeeId: ID;
	employeeId: ID;
	/** The first meeting, and how long each one lasts. */
	startAt: Date;
	durationMinutes: number;
	timeZone: string;
	/** A recurrence rule, for example every second Tuesday. */
	recurrenceRule: string;
}

export interface IPerformanceMeetingSeries extends IPerformanceMeetingSeriesInput {
	eventId: ID;
	nextStartAt: Date | null;
}

export interface IPerformanceCalendar {
	createSeries(input: IPerformanceMeetingSeriesInput, scope: IPerformanceScope): Promise<{ eventId: ID }>;
	updateSeries(
		eventId: ID,
		changes: Partial<IPerformanceMeetingSeriesInput>,
		scope: IPerformanceScope
	): Promise<void>;
	cancelSeries(eventId: ID, scope: IPerformanceScope): Promise<void>;
	/** The series an employee leads or takes part in. */
	seriesOf(employeeId: ID, scope: IPerformanceScope): Promise<IPerformanceMeetingSeries[]>;
}

/** Injection token of {@link IPerformanceMeetings}; unbound, one-to-ones are hidden. */
export const PERFORMANCE_MEETINGS = 'PERFORMANCE_MEETINGS';

export interface IPerformanceMeetingNote {
	meetingId: ID;
	heldAt: Date;
	text: string;
}

/** Something worth talking about, suggested for the agenda of the next meeting. */
export interface IPerformanceAgendaSuggestion {
	title: string;
	source: IReviewEvidenceSource;
}

export interface IPerformanceMeetings {
	/** The meeting of one occurrence of a series, with its agenda and shared notes. */
	meetingOf(eventId: ID, occurrenceStartAt: Date, scope: IPerformanceScope): Promise<{ meetingId: ID } | null>;
	/** The notes a manager and a report share, never the private ones. */
	sharedNotes(
		participants: { managerEmployeeId: ID; employeeId: ID },
		period: { from: string; to: string },
		scope: IPerformanceScope
	): Promise<IPerformanceMeetingNote[]>;
}

/** Injection token of {@link IPerformanceAssistant}; unbound, no draft is offered. */
export const PERFORMANCE_ASSISTANT = 'PERFORMANCE_ASSISTANT';

export interface IPerformanceAssistant {
	/** Drafts a summary from the evidence of one review alone: nobody else's data is handed over. */
	draftSummary(
		evidence: IReviewEvidence,
		scope: IPerformanceScope
	): Promise<{ statements: IReviewDraftStatement[]; flags: IReviewWordingFlag[]; aiRunId: ID | null }>;
	/** Looks for wording that may carry bias in a summary somebody wrote. */
	checkWording(text: string, scope: IPerformanceScope): Promise<IReviewWordingFlag[]>;
}

/** Injection token of the sources of metrics (multi); a metric no loaded source answers keeps its last value. */
export const PERFORMANCE_METRIC_SOURCE = 'PERFORMANCE_METRIC_SOURCE';

export interface IPerformanceMetricQuery {
	metric: KeyResultMetricEnum;
	filter: IKeyResultMetricFilter;
	reportDefinitionKey?: string | null;
	measureKey?: string | null;
	from: string;
	to: string;
}

/** A feature that holds the figures of one or more metrics. */
export interface IPerformanceMetricSource {
	readonly metrics: readonly KeyResultMetricEnum[];
	/** @returns The value, or null when the feature is switched off for the organization. */
	value(query: IPerformanceMetricQuery, scope: IPerformanceScope): Promise<DecimalString | null>;
	/** The events of the source after which its metrics are read again. */
	readonly refreshOn?: readonly string[];
	/** What the filter form of a metric offers, as the source describes it. */
	readonly filterOptions?: JsonData;
}
