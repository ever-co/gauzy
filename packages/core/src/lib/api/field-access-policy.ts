import { FieldAccessMode, IFieldAccessDecision, IFieldAccessPolicy } from '@gauzy/contracts';

/**
 * The field rules of the installation: which fields of a record a viewer may see, see masked, or set.
 *
 * A package that keeps such rules binds its policy to this token, in a module every module can reach. `FieldVisibility`
 * consults it after the permissions `@VisibleWith` declares, on every surface that goes through it: the REST projection
 * and write check, the fields a GraphQL resolver guards, and each item of a batch. The two never widen one another. With
 * nothing bound, `@VisibleWith` alone decides, as if the policy did not exist.
 *
 * What the policy is asked:
 *
 * - A **read** hands it the record as it was loaded, so a rule may depend on any of its values.
 * - A **write** hands it no record: the values of a request body are the caller's own words, not the stored record. A
 *   rule that depends on the record answers its strictest mode there.
 * - A write of a **relation** asks about both of its names, whichever the body carries: `project` and `projectId`, `tags`
 *   and `tagIds`. A rule for one of them is enough.
 * - A record type is named by its key in the record type registry, which is the name of its entity (`Task`). A record of
 *   any other class is named by that class, so the rules of a document's lines are asked about under the lines' class.
 * - A field the answer does not mention has no rule and is treated as today.
 */
export const FIELD_ACCESS_POLICY = Symbol('FIELD_ACCESS_POLICY');

/** The policy consulted in this process. */
let boundPolicy: IFieldAccessPolicy | undefined;

/**
 * Makes a policy the one this process consults.
 *
 * `FieldVisibility` calls it with the policy bound to {@link FIELD_ACCESS_POLICY}. It is kept for the process because
 * not every `FieldVisibility` is built by the container: a route that mounts the projection from a decorator gets one
 * without providers, and must apply the same rules.
 *
 * @param policy The policy. Binding the same one again changes nothing.
 * @throws Error when another policy is bound: the rules of one of the two would silently not apply.
 */
export function bindFieldAccessPolicy(policy: IFieldAccessPolicy): void {
	if (boundPolicy && boundPolicy !== policy) {
		throw new Error('Two field access policies are bound: only one can decide which fields a viewer reaches.');
	}
	boundPolicy = policy;
}

/**
 * Stops consulting a policy, when the application it belongs to has shut down.
 *
 * @param policy The policy. Nothing happens when it is not the one consulted.
 */
export function releaseFieldAccessPolicy(policy: IFieldAccessPolicy): void {
	if (boundPolicy === policy) {
		boundPolicy = undefined;
	}
}

/** The policy this process consults, or `undefined` when none is bound. */
export function boundFieldAccessPolicy(): IFieldAccessPolicy | undefined {
	return boundPolicy;
}

/** What a policy answered, by field. */
export type FieldAccessDecisions = Record<string, IFieldAccessDecision>;

/**
 * The decision about one field.
 *
 * @param decisions What the policy answered.
 * @param field The field.
 * @returns The decision, or `undefined` when the policy has no rule for it. Only the answer's own keys count: a request
 * body may name a field `constructor`.
 */
export function decisionAbout(
	decisions: FieldAccessDecisions | null | undefined,
	field: string
): IFieldAccessDecision | undefined {
	if (!decisions || !Object.prototype.hasOwnProperty.call(decisions, field)) {
		return undefined;
	}
	return decisions[field];
}

/** Whether a decision shows the field's value as it is. */
export function isReadable(decision: IFieldAccessDecision | undefined): boolean {
	return !decision || decision.mode === FieldAccessMode.READ_ONLY || decision.mode === FieldAccessMode.EDITABLE;
}

/** Whether a decision lets the viewer set the field. A masked field cannot be set: what a form sends back is the mask. */
export function isWritable(decision: IFieldAccessDecision | undefined): boolean {
	return !decision || decision.mode === FieldAccessMode.EDITABLE;
}

/**
 * The record type a resource name stands for: `task` is `Task`, `time_log` is `TimeLog`.
 *
 * @param resource The name a query schema, a bulk route or a field resolver gives its resource.
 * @returns The record type key.
 */
export function recordTypeOfResource(resource: string): string {
	return resource
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean)
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join('');
}
