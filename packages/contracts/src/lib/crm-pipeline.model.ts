import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';

/**
 * Pipelines and stages as the CRM uses them: what a pipeline serves, what a stage means, the rules a record meets when
 * it enters a stage, and the history of its moves.
 */

/** What moves through a pipeline. Every pipeline that predates the CRM serves deals. */
export enum PipelineKind {
	DEAL = 'DEAL',
	LEAD = 'LEAD'
}

/** What a stage means for the records in it. Every stage that predates the CRM is an open one. */
export enum PipelineStageKind {
	OPEN = 'OPEN',
	/** Still open, but waiting: it counts as open everywhere. */
	ON_HOLD = 'ON_HOLD',
	/** A deal that enters it is won. */
	WON = 'WON',
	/** A record that enters it is lost, once a reason is given. */
	LOST = 'LOST'
}

/** Where a field that a stage requires is defined. */
export enum PipelineStageFieldSource {
	/** A field of the lead or deal itself. */
	STANDARD = 'STANDARD',
	/** A custom field of the organization. */
	CUSTOM = 'CUSTOM'
}

/** A field that must have a value before a record enters the stage. */
export interface IPipelineStageRequiredField {
	source: PipelineStageFieldSource;
	/** The property name of a standard field, or the key of a custom field. */
	key: string;
}

/** The rules of one stage. */
export interface IPipelineStageRules {
	kind?: PipelineStageKind;
	/** The color of the stage on boards and in selectors, as a CSS color. */
	color?: string;
	/** The probability in percent (0–100) a deal gets when it enters the stage. Null leaves the deal's own. */
	probability?: number;
	/** After this many days in the stage without activity a record is stale. Null means it never is. */
	staleAfterDays?: number;
	requiredFields?: IPipelineStageRequiredField[];
}

/** The two kinds of record that move through stages. */
export enum CrmStageRecordType {
	LEAD = 'LEAD',
	DEAL = 'DEAL'
}

/** Who made a change to a CRM record. */
export enum CrmActorType {
	USER = 'USER',
	AUTOMATION = 'AUTOMATION',
	/** An agent, on behalf of the user who confirmed the change. */
	AGENT = 'AGENT',
	SYSTEM = 'SYSTEM'
}

/** One stay of a lead or deal in a stage. */
export interface ICrmStageHistoryEntry extends IBasePerTenantAndOrganizationEntityModel {
	recordType: CrmStageRecordType;
	recordId: ID;
	pipelineId: ID;
	/** The stage the record came from. Null for the first stage it was put in. */
	fromStageId?: ID;
	toStageId: ID;
	enteredAt: Date;
	/** Null while the record is still in the stage. */
	leftAt?: Date;
	/** The time spent in the stage, set when the record leaves it. */
	durationSeconds?: number;
	actorType: CrmActorType;
	/** The user who made the change, or on whose behalf an agent made it. */
	actorUserId?: ID;
	reason?: string;
}

/** What a caller states when a lead or deal is moved to a stage. */
export interface ICrmStageMoveInput {
	stageId: ID;
	/** Values for the required fields the record does not have yet, by field key. */
	fields?: Record<string, unknown>;
	/** The lost reasons, when the target stage is a lost one. */
	reasonIds?: ID[];
	note?: string;
}

const CLOSED_STAGE_KINDS: readonly unknown[] = Object.freeze([PipelineStageKind.WON, PipelineStageKind.LOST]);

/** Whether a value read from a request or a column is a pipeline kind. */
export function isPipelineKind(value: unknown): value is PipelineKind {
	return (Object.values(PipelineKind) as unknown[]).includes(value);
}

/** Whether a value read from a request or a column is a stage kind. */
export function isPipelineStageKind(value: unknown): value is PipelineStageKind {
	return (Object.values(PipelineStageKind) as unknown[]).includes(value);
}

/** Whether a record that enters a stage of this kind is closed. A stage without a kind is an open one. */
export function isClosedPipelineStageKind(
	kind: PipelineStageKind | null | undefined
): kind is PipelineStageKind.WON | PipelineStageKind.LOST {
	return CLOSED_STAGE_KINDS.includes(kind);
}
