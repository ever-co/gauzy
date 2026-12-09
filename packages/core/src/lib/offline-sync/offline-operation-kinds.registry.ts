import { Injectable } from '@nestjs/common';
import {
	IOfflineOperationKind,
	IOfflineOperationKindRegistry,
	OFFLINE_OPERATION_KIND_MAX_LENGTH,
	OFFLINE_OWNER_TYPE_MAX_LENGTH
} from '@gauzy/contracts';

/**
 * The token a feature injects the kind registry under (optionally, so the feature still starts in a process
 * without offline sync). It is aliased to {@link OfflineOperationKindRegistry}, so there is one registry.
 */
export const OFFLINE_OPERATION_KINDS = 'OFFLINE_OPERATION_KINDS';

/** Dotted and lower case, at least two segments: `manufacturing.card.start`, `lot-serial.capture`. */
const KIND_PATTERN = /^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/;

/** `manufacturing.operation_card`, `field_service.visit`, `QUALITY_INSPECTION`. */
const OWNER_TYPE_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]*$/;

function isNameWithin(value: unknown, pattern: RegExp, maxLength: number): boolean {
	if (typeof value !== 'string') {
		return false;
	}
	const isShortEnough = value.length <= maxLength;
	return isShortEnough && pattern.test(value);
}

function isPermissionList(value: unknown): boolean {
	if (!Array.isArray(value)) {
		return false;
	}
	// `Array.from` reads an empty slot as `undefined`, which `every` alone would skip.
	return Array.from(value).every((permission) => typeof permission === 'string' && permission.length > 0);
}

function isOptionalFunction(value: unknown): boolean {
	if (value === undefined) {
		return true;
	}
	return typeof value === 'function';
}

/**
 * Refuses a declaration the offline sync could not apply safely. A wrong declaration is a deployment mistake, so
 * it fails when the feature starts rather than when a device uploads.
 */
function assertUsableKind(declaration: IOfflineOperationKind): void {
	if (!declaration) {
		throw new Error('An offline operation kind must be declared as an object.');
	}
	const name = declaration.kind;
	if (!isNameWithin(name, KIND_PATTERN, OFFLINE_OPERATION_KIND_MAX_LENGTH)) {
		throw new Error(
			`The offline operation kind "${name}" must be dotted lower case, at most ${OFFLINE_OPERATION_KIND_MAX_LENGTH} characters.`
		);
	}
	if (!isNameWithin(declaration.ownerType, OWNER_TYPE_PATTERN, OFFLINE_OWNER_TYPE_MAX_LENGTH)) {
		throw new Error(
			`The offline operation kind "${name}" must name an owner type of at most ${OFFLINE_OWNER_TYPE_MAX_LENGTH} characters.`
		);
	}
	if (!isPermissionList(declaration.permissions)) {
		throw new Error(`The offline operation kind "${name}" must list the permissions it applies with.`);
	}
	const hasResolvePermission = isPermissionList(declaration.resolvePermissions);
	if (!hasResolvePermission || declaration.resolvePermissions.length === 0) {
		throw new Error(`The offline operation kind "${name}" must name the permission that resolves its exceptions.`);
	}
	if (typeof declaration.apply !== 'function') {
		throw new Error(`The offline operation kind "${name}" declares no apply handler.`);
	}
	if (!isOptionalFunction(declaration.resolve)) {
		throw new Error(`The offline operation kind "${name}" declares a resolve handler that is not a function.`);
	}
}

/**
 * The offline operation kinds the loaded features contributed.
 *
 * A feature registers its kinds when its module starts; the offline sync applies an operation only through the
 * kind it names, and refuses a kind nothing registered.
 */
@Injectable()
export class OfflineOperationKindRegistry implements IOfflineOperationKindRegistry {
	private readonly kinds = new Map<string, IOfflineOperationKind>();

	/**
	 * Registers a kind. Registering the same declaration again does nothing, so a module loaded twice still starts.
	 *
	 * @param declaration The kind, its owner type, its permissions and its handlers.
	 * @throws Error when the declaration is unusable, or another declaration holds the kind.
	 */
	register(declaration: IOfflineOperationKind): void {
		assertUsableKind(declaration);
		const registered = this.kinds.get(declaration.kind);
		if (registered === declaration) {
			return;
		}
		if (registered) {
			throw new Error(`The offline operation kind "${declaration.kind}" is already registered.`);
		}
		this.kinds.set(declaration.kind, declaration);
	}

	/**
	 * @param kind The kind an operation names.
	 * @returns The declaration, or undefined when no loaded feature registered the kind.
	 */
	find(kind: string): IOfflineOperationKind | undefined {
		return this.kinds.get(kind);
	}

	/**
	 * @returns Every registered kind, in registration order.
	 */
	all(): IOfflineOperationKind[] {
		return [...this.kinds.values()];
	}
}
