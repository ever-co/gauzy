import { ProjectBillingEnum } from '@gauzy/contracts';

/** The billing methods anyone can pick on the project form. */
const OFFERED_METHODS: readonly ProjectBillingEnum[] = [
	ProjectBillingEnum.RATE,
	ProjectBillingEnum.FLAT_FEE,
	ProjectBillingEnum.MILESTONES
];

/**
 * The billing methods the project form offers.
 *
 * A retainer needs an allowance this form has no field for, so it is offered only on a project that bills by one
 * already: the form then shows what the project holds, and saving it changes nothing.
 *
 * @param current The billing method of the edited project, if any.
 * @returns The methods, in the order the form lists them.
 */
export function projectBillingOptions(current?: ProjectBillingEnum | null): ProjectBillingEnum[] {
	const isOffered = !current || OFFERED_METHODS.includes(current);
	if (isOffered) {
		return [...OFFERED_METHODS];
	}
	return [...OFFERED_METHODS, current];
}
