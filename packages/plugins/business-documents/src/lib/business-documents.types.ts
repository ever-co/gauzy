import { DocumentPolicyCheck, DocumentTypePolicies } from '@gauzy/contracts';

/** The organization settings the engine reads, decoded. */
export interface IBusinessDocumentsSettings {
	/** Days an engine change set stays open before it expires; orders keep their own change expiry. */
	changeSetExpiryDays: number;
	/** What a unit price outside the source's price tolerance does on a document created from it. */
	priceToleranceAction: DocumentPolicyCheck;
	priceTolerancePercent: number;
	/** The document types whose users pick the series on each document. */
	seriesPickTypes: string[];
	typePolicies: DocumentTypePolicies;
}
