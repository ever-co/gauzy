import type { ITermsAcceptanceDocument } from '@gauzy/contracts';

/** How many days after a person first saw the notice a new version applies to them. */
export const TERMS_NOTICE_DAYS = 30;

/**
 * By document and version: the first calendar day on which a version may apply to a person who accepted an
 * earlier one, however early they saw the notice.
 *
 * A version that is not listed has no date of its own, and the notice names none for it.
 */
export const TERMS_NOTICE_NOT_BEFORE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	'tos:gauzy': { '1.2.0': '2027-01-20' }
};

/**
 * The calendar day (UTC, `YYYY-MM-DD`) from which a version applies to a person who has not accepted it: the
 * later of {@link TERMS_NOTICE_DAYS} after they first saw the notice and the version's own first day.
 *
 * @param document The document and version the notice is about.
 * @param firstSeenAt When the person first saw the notice.
 * @returns The day, or null for a version without a date of its own.
 */
export function termsApplyFrom(
	{ documentId, version }: Pick<ITermsAcceptanceDocument, 'documentId' | 'version'>,
	firstSeenAt: Date
): string | null {
	const notBefore = TERMS_NOTICE_NOT_BEFORE[documentId]?.[version];

	if (!notBefore) {
		return null;
	}

	const day = new Date(firstSeenAt);
	day.setUTCDate(day.getUTCDate() + TERMS_NOTICE_DAYS);
	const noticeEnds = day.toISOString().slice(0, 10);

	return noticeEnds > notBefore ? noticeEnds : notBefore;
}
