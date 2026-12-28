import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';

/** Who gave a recognition. */
export enum RecognitionSourceEnum {
	PERSON = 'PERSON',
	/** An automation flow, which gives in nobody's name. */
	FLOW = 'FLOW'
}

/** A recognition between colleagues, and the points it moves. */
export interface IRecognitionEntry extends IBasePerTenantAndOrganizationEntityModel {
	/** Null when a flow gave it. */
	giverEmployeeId?: ID | null;
	receiverEmployeeId: ID;
	message: string;
	points: number;
	/** The record it is about, when there is one. */
	recordType?: string | null;
	recordId?: ID | null;
	/** Shown to the receiver and their managers only. */
	isPrivate: boolean;
	source: RecognitionSourceEnum;
	flowId?: ID | null;
	/** The month its points count in, as `YYYY-MM`. */
	period: string;
}
