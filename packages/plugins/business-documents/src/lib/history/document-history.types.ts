import { BusinessDocumentState, ID, IDocumentActor, IDocumentRef, JsonData } from '@gauzy/contracts';

/** Where a document stands at one moment. */
export interface IDocumentStanding {
	state: BusinessDocumentState;
	version: number;
}

/** One action on a document, as the engine records it. */
export interface IDocumentActionRecord {
	ref: IDocumentRef;
	/** A `DocumentAction`, or the code of the engine part that acted. */
	action: string;
	actor: IDocumentActor;
	/** Left out when the action brought the document into being. */
	before?: IDocumentStanding;
	after: IDocumentStanding;
	reason?: string;
	changeSetId?: ID;
	/** Anything else the history shows about the action. */
	details?: JsonData;
}

/** What the `data` column of the activity row of an action holds. */
export type DocumentActionData = Omit<IDocumentActionRecord, 'ref' | 'actor'> & {
	/** The account that acted; none for the platform on its own. */
	userId?: ID;
};
