import { HttpStatus, Provider, Type } from '@nestjs/common';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { oauthAppScopesAllowWrites } from '../auth/oauth-app-scope';
import { RequestContext } from '../core/context';
import { ApiErrorCode } from '../core/errors/api-error-codes';
import { ApiException } from '../core/errors/api-exception';
import { attachedRolePermissionVerdict } from '../shared/guards/attached-role-permissions';
import { declaredRecordType, recordWriterToken } from './record-type.registry';

/** One record a writer changes. */
export interface IRecordRef {
	readonly recordType: string;
	readonly id: ID;
	/** The organization the caller states the record is in: a record of another one answers as a missing one. */
	readonly organizationId: ID;
}

/** How a write is checked beyond the record type's own rules. */
export interface IRecordWriteOptions {
	/**
	 * The version the caller read the record at. A record that changed since is refused with `409` and its current
	 * version. Without one, no version is checked, as the type's own update route checks none.
	 */
	readonly expectedVersion?: string;
}

/** What a write answers. */
export interface IRecordWriteResult<TRecord> {
	readonly record: TRecord;
	/** The record's version after the write, which the next write of the same caller states. */
	readonly version: string;
}

/**
 * A record type's own update path, for the writes that do not come through its routes: inline edits, bulk actions,
 * automations and imports.
 *
 * A writer asks what the type's update route asks (its permissions, its validation, the record's organization),
 * checks the version the caller read, and writes through the command the route dispatches, so no write reaches a
 * record by a rule of its own. The caller is the signed-in user of the request.
 */
export interface IRecordWriter<TRecord = unknown> {
	/** Refuses a caller who may not edit records of the type. */
	assertCanEdit(): void;
	update(
		ref: IRecordRef,
		patch: Readonly<Record<string, unknown>>,
		options?: IRecordWriteOptions
	): Promise<IRecordWriteResult<TRecord>>;
}

/**
 * The providers that bind a writer to its record type, for the module that hosts what the writer writes through.
 *
 * @param recordType The record type key.
 * @param writer The writer class.
 */
export function recordWriterProviders(recordType: string, writer: Type<IRecordWriter>): Provider[] {
	return [writer, { provide: recordWriterToken(recordType), useExisting: writer }];
}

/** Whether the request's credential may write at all: a third-party app's token only with a write scope. */
function credentialMayWrite(): boolean {
	const scopes = RequestContext.currentOAuthAppScopes();
	if (scopes === null) {
		return true;
	}
	return oauthAppScopesAllowWrites(scopes);
}

/** Whether the caller's current role holds one of the permissions, decided as the permission guard decides it. */
function roleHoldsAnyOf(permissions: readonly string[]): boolean {
	if (permissions.length === 0) {
		return true;
	}
	const user = RequestContext.currentUser();
	const tenantId = RequestContext.currentTenantId();
	const verdict = attachedRolePermissionVerdict(user, tenantId, permissions as readonly PermissionsEnum[]);
	return verdict === true;
}

/**
 * Refuses a caller who may not edit the records of a type, with the permissions its update route asks for.
 *
 * Decided from the role state the request carries, as the permission guard decides a route; a request that carries
 * none is refused rather than looked up.
 *
 * @param recordTypeKey The record type key.
 * @throws ApiException `401` without a signed-in user, `403` for a credential that may not write or a role that
 *   holds none of the type's edit permissions.
 */
export function assertMayEditRecords(recordTypeKey: string): void {
	const recordType = declaredRecordType(recordTypeKey);
	if (!recordType) {
		throw new Error(`Record type "${recordTypeKey}" is not declared, so nothing may edit its records`);
	}
	if (!RequestContext.currentUser()) {
		throw new ApiException(HttpStatus.UNAUTHORIZED, ApiErrorCode.AUTH_REQUIRED, 'Sign in to change records.');
	}
	const permissions = recordType.permissions.edit;
	const mayEdit = credentialMayWrite() && roleHoldsAnyOf(permissions);
	if (mayEdit) {
		return;
	}
	throw new ApiException(
		HttpStatus.FORBIDDEN,
		ApiErrorCode.PERMISSION_DENIED,
		`Changing ${recordType.labels.plural.toLowerCase()} needs one of these permissions: ${permissions.join(', ')}.`,
		{ permissions: [...permissions] }
	);
}

/**
 * The version of a record whose type keeps no version column: the time it was last written.
 *
 * @param updatedAt The record's last write time.
 * @returns The time as an ISO string, or an empty string for a record that carries none.
 */
export function updatedAtVersionOf(updatedAt: Date | string | null | undefined): string {
	if (!updatedAt) {
		return '';
	}
	return new Date(updatedAt).toISOString();
}

/**
 * Refuses a write on a record that changed since the caller read it.
 *
 * @param expected The version the caller read, or nothing when it states none.
 * @param current The record's version now, from {@link updatedAtVersionOf}.
 * @throws ApiException `400` for a version that is no time, `409` with both versions for a record that moved on.
 */
export function assertUpdatedAtVersion(expected: string | undefined, current: string): void {
	if (expected === undefined) {
		return;
	}
	const expectedTime = Date.parse(expected);
	if (Number.isNaN(expectedTime)) {
		throw new ApiException(
			HttpStatus.BAD_REQUEST,
			ApiErrorCode.VALIDATION_FAILED,
			`"${expected}" is not a record version.`
		);
	}
	if (expectedTime === Date.parse(current)) {
		return;
	}
	throw new ApiException(
		HttpStatus.CONFLICT,
		ApiErrorCode.ENTITY_VERSION_CONFLICT,
		'The record changed since it was read. Read it again, then make the change.',
		{ expectedVersion: expected, actualVersion: current }
	);
}
