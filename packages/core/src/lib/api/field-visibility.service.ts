import { HttpStatus, Inject, Injectable, OnApplicationShutdown, Optional } from '@nestjs/common';
import { FieldAccessMode, IFieldAccessPolicy, IViewer, PermissionsEnum } from '@gauzy/contracts';
import { currentAccessViewer } from '../core/context/access-viewer';
import { RequestContext } from '../core/context/request-context';
import { ApiErrorCode } from '../core/errors/api-error-codes';
import { ApiException } from '../core/errors/api-exception';
import {
	bindFieldAccessPolicy,
	boundFieldAccessPolicy,
	decisionAbout,
	FIELD_ACCESS_POLICY,
	FieldAccessDecisions,
	isReadable,
	isWritable,
	recordTypeOfResource,
	releaseFieldAccessPolicy
} from './field-access-policy';
import {
	classNameOf,
	IResponseProjectionOptions,
	IResponseRecords,
	responseRecordsOf,
	WithheldFields,
	withheldFieldsOf,
	withholdFields
} from './field-access-projection';
import { maskFieldValue } from './field-mask';
import {
	VisibleWithField,
	collectVisibleWithFields,
	lowerFirst,
	projectEntity,
	projectValue
} from './visibility-metadata';

/**
 * The field a visibility decision is about.
 *
 * Supplying it is what lets the platform answer with a message an operator can act on —
 * `Field 'Order.costTotal' is not readable by this caller.` — instead of a bare denial. `resource`
 * is the type name as the schema spells it (`Order`, `OrderLine`); the lower-case resource name a
 * client branches on is derived from it, so the two can never disagree.
 */
export interface IVisibilityField {
	/** The type the field belongs to, as the schema spells it: `Order`. */
	readonly resource?: string;
	/** The property name: `costTotal`. */
	readonly field?: string;
	/** Whether the caller is trying to read the field or to set it. Defaults to reading. */
	readonly mode?: 'read' | 'write';
}

/**
 * Why a field was withheld, in the shape both surfaces report it.
 */
export interface IVisibilityDenial {
	/** The stable code a client branches on. */
	readonly code: ApiErrorCode;
	/** The HTTP status the equivalent REST answer carries. */
	readonly status: number;
	/** The field's owner and name, already lower-cased for the error's details. */
	readonly details: Record<string, unknown>;
	/** The message, naming the field when the caller supplied it. */
	readonly message: string;
}

/** Options of {@link FieldVisibility.guard}. */
export interface IVisibilityGuardOptions extends IVisibilityField {
	/**
	 * Receives the denial instead of having it thrown.
	 *
	 * A GraphQL field resolver needs no hook — it declares the field nullable, so a thrown denial
	 * resolves that field to `null` and appends the typed error, which is the documented response.
	 * The hook exists for a surface that collects denials itself and renders them in one place.
	 */
	readonly onDenied?: (denial: IVisibilityDenial) => void;
	/** The record the field belongs to, for a field rule that depends on its values. */
	readonly record?: object;
}

/** The field access policy of the process, and who it is asked about. */
interface IConsultedPolicy {
	readonly policy: IFieldAccessPolicy;
	readonly viewer: IViewer;
}

/**
 * Decides what one caller may see and set, and applies that decision to a response.
 *
 * The service is the single place the platform asks "may this caller see this field". It reads the
 * caller's grants from the request context — the same set the guard chain enforces routes with, so
 * a field gate can never be wider than the route that returned the row — and it applies the
 * decision through a property delete, never a null: a caller that does not hold the permission
 * cannot tell a withheld value from a field the resource does not have.
 *
 * It is used on both surfaces: the REST projection interceptor hands it each row of a response, and
 * a GraphQL field resolver calls {@link guard} around the read of a gated field. Because both go
 * through one declaration on the entity and one predicate, the two surfaces cannot drift.
 *
 * An installation may keep field rules beside those declarations: a policy bound to `FIELD_ACCESS_POLICY`. It is
 * consulted after the permission, about the fields the permission leaves, so the stricter of the two applies. It may
 * also mask a field, or let it be read and not set. A caller nobody signed in as has no viewer to ask it about.
 */
@Injectable()
export class FieldVisibility implements OnApplicationShutdown {
	/** {@link canSee}, as the projection takes it. */
	private readonly predicate = (permission: PermissionsEnum): boolean => this.canSee(permission);

	constructor(@Optional() @Inject(FIELD_ACCESS_POLICY) private readonly policy?: IFieldAccessPolicy) {
		if (policy) {
			bindFieldAccessPolicy(policy);
		}
	}

	/** Lets go of the policy of this application once it answers no more requests. */
	public onApplicationShutdown(): void {
		if (this.policy) {
			releaseFieldAccessPolicy(this.policy);
		}
	}

	/**
	 * Whether the current caller holds a permission.
	 *
	 * The bearer token's claim is asked first, because that is the set the guard chain enforces with
	 * and a field gate must never be wider than its route. A credential that carries the granted set
	 * on the principal rather than in a token — an API key resolved by its own guard — is honoured
	 * through the same declaration, so the same resource renders the same way for a staff caller and
	 * for a machine caller.
	 *
	 * @param permission The permission to test.
	 * @returns True when the caller holds it.
	 */
	public canSee(permission: PermissionsEnum): boolean {
		if (RequestContext.hasPermission(permission)) {
			return true;
		}

		try {
			const granted = (RequestContext.currentUser() as { permissions?: PermissionsEnum[] } | null)?.permissions;

			return Array.isArray(granted) && granted.includes(permission);
		} catch {
			// Reading the caller's grants must never turn a response into a 500. Failing to read them
			// is the same answer as not holding the permission, which is the safe direction for a gate.
			return false;
		}
	}

	/**
	 * The denial a caller that does not hold a permission receives.
	 *
	 * @param permission The permission that was required.
	 * @param field The field the decision is about, when it is known.
	 * @returns The denial, in the shape both surfaces report it.
	 */
	public denialFor(permission: PermissionsEnum, field: IVisibilityField = {}): IVisibilityDenial {
		return denialOf(field, { requiredPermission: permission });
	}

	/**
	 * Refuses the request when the caller does not hold a permission.
	 *
	 * It is what the write path uses: a body that carries a gated field is refused here, before the
	 * service runs, so a value the caller may not set is never handed to a handler at all.
	 *
	 * @param permission The permission that is required.
	 * @param field The field the decision is about, when it is known.
	 * @throws ApiException `403 PERMISSION_DENIED` when the caller does not hold it.
	 */
	public assertCanSee(permission: PermissionsEnum, field: IVisibilityField = {}): void {
		if (this.canSee(permission)) {
			return;
		}

		throw exceptionOf(this.denialFor(permission, field));
	}

	/**
	 * Reads a gated field, or declines to.
	 *
	 * ```ts
	 * @VisibleWith(PermissionsEnum.ORDERS_VIEW_COST)
	 * @Query(() => Decimal, { nullable: true })
	 * public async costTotal(@Parent() order: IOrder) {
	 * 	return this.visibility.guard(PermissionsEnum.ORDERS_VIEW_COST, () => order.costTotal, {
	 * 		resource: 'Order',
	 * 		field: 'costTotal'
	 * 	});
	 * }
	 * ```
	 *
	 * The read is a callback rather than a value so a resolver can keep the field's own loading logic
	 * inside it and so nothing is read — no lazy relation, no secondary query — for a caller that may
	 * not see the result.
	 *
	 * With a field access policy bound, a field named by `resource` and `field` is asked about as well. A hidden one is
	 * denied as a missing permission is. A masked one resolves to its mask when it is text; any other type cannot carry
	 * a mask, since the schema fixes the type of the field, and is denied.
	 *
	 * @param permission The permission required to read the field.
	 * @param read Produces the value; only invoked when the caller holds the permission.
	 * @param options The field's owner and name, and an optional denial sink.
	 * @returns The value, or null when the denial was handed to `onDenied`.
	 * @throws ApiException `403 PERMISSION_DENIED` when the caller does not hold the permission, or a
	 * field rule withholds the field, and no denial sink was supplied. A GraphQL field declared nullable
	 * resolves to `null` with the typed error appended, which is the contract's shape for a withheld field.
	 */
	public async guard<T>(
		permission: PermissionsEnum,
		read: () => T | Promise<T>,
		options: IVisibilityGuardOptions = {}
	): Promise<T | null> {
		if (!this.canSee(permission)) {
			return withhold(this.denialFor(permission, options), options);
		}

		const consulted = this.consulted();
		const { resource, field, record } = options;

		if (!consulted || !resource || !field) {
			return read();
		}

		const answer = await consulted.policy.decide(recordTypeOfResource(resource), [field], consulted.viewer, record);
		const decision = decisionAbout(answer, field);

		if (isReadable(decision)) {
			return read();
		}

		if (decision.mode === FieldAccessMode.MASKED) {
			const value = await read();

			if (value === null || value === undefined) {
				return value;
			}

			if (typeof value === 'string') {
				return maskFieldValue(value, decision.maskKeep) as T;
			}
		}

		return withhold(denialOf(options), options);
	}

	/**
	 * Projects one row in place.
	 *
	 * @param entity The row.
	 * @param entityType The row's class; taken from the row itself when it is not given.
	 * @returns The same row, with every gated field the caller may not see removed. While a field access policy is
	 * bound, a promise of the row: a copy of it when the policy hides or masks one of its fields.
	 */
	public project<T extends object>(entity: T, entityType?: unknown): T | Promise<T> {
		const projectInPlace = (): void => {
			projectEntity(entity, collectVisibleWithFields(entityType ?? entity.constructor), this.predicate);
		};
		const consulted = this.consulted();

		if (!consulted) {
			projectInPlace();

			return entity;
		}

		const row = responseRecordsOf(entity, this.predicate, { entityType, maxDepth: 0 });

		return this.withheldFrom(row, consulted).then((withheld) => {
			projectInPlace();

			return withholdFields(entity, row, withheld);
		});
	}

	/**
	 * Projects a whole response in place: one row, a list, or a pagination envelope around either.
	 *
	 * @param value The value a handler returned.
	 * @param options Walk options, and what a field access policy needs to know about the route.
	 * @returns The same value, projected. While a field access policy is bound, a promise of the response: what the
	 * policy hides or masks is left out of a copy of the rows concerned, and the rows themselves are not touched.
	 * @throws ApiException `403 PERMISSION_DENIED`, through the promise, when the policy hides a field the request asked
	 * for by name (`options.requested`) from one of the rows.
	 */
	public projectResponse<T>(value: T, options: IResponseProjectionOptions = {}): T | Promise<T> {
		const consulted = this.consulted();

		if (!consulted) {
			return projectValue(value, this.predicate, options);
		}

		const response = responseRecordsOf(value, this.predicate, options);

		return this.withheldFrom(response, consulted).then((withheld) => {
			refuseHiddenSelection(response, withheld, options.requested ?? []);
			projectValue(value, this.predicate, options);

			return withholdFields(value, response, withheld);
		});
	}

	/**
	 * Which of the bodies of a write carry a field the caller may not set, by the field rules of the installation.
	 *
	 * What a permission withholds is checked where the write enters (`assertCanSee`). This adds the policy bound to
	 * `FIELD_ACCESS_POLICY`, which lets a field be set only when it answers `EDITABLE`. With none bound, no body is
	 * refused.
	 *
	 * A relation can be written under two names, itself and its identifier (`project` and `projectId`, `tags` and
	 * `tagIds`). The policy is asked about both, and either refuses the field.
	 *
	 * @param bodies The body of the write, or of each item of a batch. A property that is `undefined` is not carried.
	 * @param recordType The record type they write, when the route knows it; otherwise the class of each body.
	 * @returns The refusal of each body that carries such a field, by its position. It names the first of them.
	 */
	public async refusedWrites(
		bodies: readonly unknown[],
		recordType?: string
	): Promise<ReadonlyMap<number, ApiException>> {
		const refusals = new Map<number, ApiException>();
		const consulted = this.consulted();

		if (!consulted) {
			return refusals;
		}

		const writes = bodies.map((body) => writeOf(body, recordType));
		const decisions = new Map<string, FieldAccessDecisions>();

		// One question for each record type, whatever the number of bodies: no stored record is part of it.
		for (const type of new Set(writes.map((write) => write.recordType).filter(Boolean))) {
			const ofType = writes.filter((write) => write.recordType === type);
			const fields = [...new Set(ofType.flatMap((write) => write.fields.flatMap((field) => field.names)))];

			if (fields.length > 0) {
				decisions.set(type, await consulted.policy.decide(type, fields, consulted.viewer));
			}
		}

		writes.forEach((write, index) => {
			const refused = write.fields.find(({ names }) =>
				names.some((name) => !isWritable(decisionAbout(decisions.get(write.recordType), name)))
			);

			if (refused) {
				refusals.set(
					index,
					exceptionOf(denialOf({ resource: write.recordType, field: refused.key, mode: 'write' }))
				);
			}
		});

		return refusals;
	}

	/**
	 * The gated fields of a class, exposed so a caller can report which field it refused without
	 * re-deriving the set.
	 *
	 * @param entityType The class.
	 * @returns The gated fields.
	 */
	public fieldsOf(entityType: unknown): readonly VisibleWithField[] {
		return collectVisibleWithFields(entityType);
	}

	/** The policy to consult for the current caller; `undefined` when none is bound or nobody is signed in. */
	private consulted(): IConsultedPolicy | undefined {
		const policy = boundFieldAccessPolicy();
		const viewer = policy ? currentAccessViewer() : null;

		return viewer ? { policy, viewer } : undefined;
	}

	/**
	 * Asks the policy about the records of a response.
	 *
	 * @param response The records of the response.
	 * @param consulted The policy and the viewer.
	 * @returns The fields it withholds, by the object that carries them, for each record that has some.
	 */
	private async withheldFrom(
		{ records }: IResponseRecords,
		{ policy, viewer }: IConsultedPolicy
	): Promise<ReadonlyMap<object, WithheldFields>> {
		const answers = await Promise.all(
			records.map(({ record, recordType, fields }) => policy.decide(recordType, [...fields], viewer, record))
		);
		const withheld = new Map<object, WithheldFields>();

		records.forEach(({ node, fields }, index) => {
			const ofRecord = withheldFieldsOf(fields, answers[index]);

			if (ofRecord.size > 0) {
				withheld.set(node, ofRecord);
			}
		});

		return withheld;
	}
}

/** What a write is asked about: the record type and the fields it carries. */
interface IFieldWrite {
	readonly recordType?: string;
	readonly fields: readonly ICarriedField[];
}

/** A field a body carries: the key it is sent as, and every name the record may have it under, that key included. */
interface ICarriedField {
	readonly key: string;
	readonly names: readonly string[];
}

/** The fields one body of a write carries. */
function writeOf(body: unknown, recordType?: string): IFieldWrite {
	if (!body || typeof body !== 'object') {
		return { fields: [] };
	}

	return {
		recordType: recordType ?? classNameOf(body),
		fields: Object.entries(body)
			.filter(([, value]) => value !== undefined)
			.map(([key, value]) => ({ key, names: [key, ...otherNamesOf(key, value)] }))
	};
}

/** The other name a carried field has when it writes a relation: `tagIds` for `tags`, `project` for `projectId`. */
function otherNamesOf(key: string, value: unknown): readonly string[] {
	const [, relation, plural] = /^(.+)Id(s?)$/.exec(key) ?? [];

	if (relation) {
		return [`${relation}${plural}`];
	}

	if (Array.isArray(value)) {
		return key.endsWith('s') ? [`${key.slice(0, -1)}Ids`] : [];
	}

	// The relation itself, or `null` to clear it.
	return typeof value === 'object' ? [`${key}Id`] : [];
}

/**
 * Refuses a request that asked by name for a field the policy hides from one of the rows it is answered with. A masked
 * field is served: it is there, with its mask.
 *
 * @throws ApiException `403 PERMISSION_DENIED` naming the field.
 */
function refuseHiddenSelection(
	{ records }: IResponseRecords,
	withheld: ReadonlyMap<object, WithheldFields>,
	requested: readonly string[]
): void {
	const roots = new Set(requested.map((path) => path.split('.')[0].trim()));

	for (const { node, recordType } of records.filter((record) => record.isRoot)) {
		for (const [field, decision] of withheld.get(node) ?? []) {
			if (roots.has(field) && decision.mode !== FieldAccessMode.MASKED) {
				throw exceptionOf(denialOf({ resource: recordType, field }));
			}
		}
	}
}

/**
 * The denial of a field, in the shape both surfaces report it.
 *
 * @param field The field, when it is known.
 * @param required What the caller lacks, for a denial a permission would lift.
 */
function denialOf(field: IVisibilityField, required: Record<string, unknown> = {}): IVisibilityDenial {
	const mode = field.mode ?? 'read';
	const details: Record<string, unknown> = { ...required };

	if (field.field) {
		details.field = field.field;
	}

	if (field.resource) {
		details.resource = lowerFirst(field.resource);
	}

	const named = field.resource && field.field ? `${field.resource}.${field.field}` : field.field;

	return {
		code: ApiErrorCode.PERMISSION_DENIED,
		status: HttpStatus.FORBIDDEN,
		details,
		message: named
			? `Field '${named}' is not ${mode === 'write' ? 'writable' : 'readable'} by this caller.`
			: `This caller may not ${mode} the requested field.`
	};
}

/** Answers a field that is withheld: through the sink of the caller when it has one, otherwise as an error. */
function withhold(denial: IVisibilityDenial, options: IVisibilityGuardOptions): null {
	if (!options.onDenied) {
		throw exceptionOf(denial);
	}

	options.onDenied(denial);

	return null;
}

function exceptionOf(denial: IVisibilityDenial): ApiException {
	return new ApiException(denial.status, denial.code, denial.message, denial.details);
}
