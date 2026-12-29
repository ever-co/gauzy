import { ID } from '@gauzy/contracts';
import { IReturnReason } from '../models/returns.model';

/** A reason as the list shows it: the ones that make another more exact stand under it. */
export interface IReasonRow {
	reason: IReturnReason;
	isVariant: boolean;
}

/** Each reason followed by its variants, in the order they came. A variant whose reason is gone stands on its own. */
export function reasonRows(reasons: readonly IReturnReason[]): IReasonRow[] {
	const known = new Set<ID>(reasons.map((reason) => reason.id));
	const isVariant = (reason: IReturnReason): boolean => !!reason.parentId && known.has(reason.parentId);
	return reasons
		.filter((reason) => !isVariant(reason))
		.flatMap((reason) => [
			{ reason, isVariant: false },
			...reasons
				.filter((variant) => isVariant(variant) && variant.parentId === reason.id)
				.map((variant) => ({ reason: variant, isVariant: true }))
		]);
}

/** Whether customers and colleagues may still pick the reason; one the API says nothing about may be picked. */
export function isOffered(reason: IReturnReason): boolean {
	return reason.isActive !== false;
}
