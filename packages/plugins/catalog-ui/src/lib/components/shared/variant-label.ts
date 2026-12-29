import { ICatalogVariant } from '../../models/catalog.model';

/** What tells a variant from its siblings: its options ("Red, L"), else the reference people gave it. */
export function variantLabel(variant: ICatalogVariant | null | undefined): string {
	const options = (variant?.options ?? []).map(({ name }) => name?.trim()).filter(Boolean);
	return options.length ? options.join(', ') : variant?.internalReference?.trim() || '';
}
