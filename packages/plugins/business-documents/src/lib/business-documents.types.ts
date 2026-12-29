import { DocumentPolicyCheck, DocumentTypePolicies, ID } from '@gauzy/contracts';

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

/** A fiscal year as document numbers show it. */
export interface IDocumentFiscalYear {
	/** What `{FISCAL_YEAR}` shows, for example `2027`. */
	label: string;
	/** Its first day, `YYYY-MM-DD`; `{FISCAL_START}` shows the year of this day. */
	startOn: string;
}

/** The organization's fiscal years, answered by the feature that keeps an accounting calendar. */
export interface IDocumentFiscalCalendar {
	/**
	 * @param organizationId The organization the document belongs to.
	 * @param day The day the document is numbered for, `YYYY-MM-DD`.
	 * @returns The fiscal year the day falls in, or `null` when the calendar has none for it.
	 */
	fiscalYearOf(organizationId: ID, day: string): Promise<IDocumentFiscalYear | null>;
}

/**
 * Token the fiscal calendar is injected under.
 *
 * Optional: with no provider bound, or for a day its calendar does not cover, the fiscal year is counted from the
 * organization's `fiscalStartDate`.
 */
export const DOCUMENT_FISCAL_CALENDAR = Symbol('DOCUMENT_FISCAL_CALENDAR');
