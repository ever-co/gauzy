import { instanceToPlain } from 'class-transformer';
import { EntityMetadata } from 'typeorm';
import { isMarkedHiddenColumn } from '../decorators/entity/hidden-column.metadata';
import { getExportRedactedProperties } from '../../export-import/export-redact.decorator';
import { CALLER_REFUSED_COLUMNS } from './caller-restricted-columns.config';

/** Any value a serialized entity would keep: only its presence is looked at. */
const PROBE_VALUE = 'probe';

type EntityClass = abstract new (...args: unknown[]) => unknown;

/** What the class of an entity states about each of its properties; decorators run once, when the class loads. */
const hiddenProperties = new WeakMap<EntityClass, Map<string, boolean>>();

/**
 * Whether a column is one no generic read answers: a credential, a token, a rate with its own route. It is decided by
 * what the entity declares, so a column added later is covered as soon as it is declared like the others:
 *
 * - `select: false` or `hidden: true` on the column;
 * - `@Exclude()` or `@Exclude({ toPlainOnly: true })`, also when a masked mirror is answered under its name;
 * - `@ExportRedacted()` (a secret in an export is a secret anywhere) or `@IsSecret()`;
 * - an entry in `CALLER_REFUSED_COLUMNS`.
 *
 * For code that answers entity fields as a plain object, where the entity's own serialization rules do not run.
 *
 * @param metadata The metadata of the entity that declares the column.
 * @param propertyPath The property, or the path of an embedded one (`customFields.name`).
 */
export function isHiddenColumn(metadata: EntityMetadata, propertyPath: string): boolean {
	const column = metadata.findColumnWithPropertyPath(propertyPath);
	if (column?.isSelect === false) {
		return true;
	}

	const refusedColumns = CALLER_REFUSED_COLUMNS[metadata.name] ?? [];
	if (refusedColumns.includes(propertyPath)) {
		return true;
	}

	const embeddedClass = column?.embeddedMetadata?.type;
	const entityClass = embeddedClass ?? metadata.target;
	if (typeof entityClass !== 'function') {
		return false;
	}
	const property = embeddedClass ? column.propertyName : propertyPath;
	return isHiddenProperty(entityClass as EntityClass, property);
}

function isHiddenProperty(entityClass: EntityClass, property: string): boolean {
	const known = hiddenProperties.get(entityClass) ?? new Map<string, boolean>();
	hiddenProperties.set(entityClass, known);

	const answer = known.get(property);
	if (answer !== undefined) {
		return answer;
	}
	const hidden = declaresHidden(entityClass, property);
	known.set(property, hidden);
	return hidden;
}

function declaresHidden(entityClass: EntityClass, property: string): boolean {
	const prototype = entityClass.prototype as object;
	if (isMarkedHiddenColumn(prototype, property)) {
		return true;
	}
	// `@IsSecret()` keys its metadata by the property itself
	if (Reflect.getMetadata(property, prototype) === true) {
		return true;
	}
	if (getExportRedactedProperties(entityClass).has(property)) {
		return true;
	}
	return isLeftOutOfAnswers(prototype, property);
}

/** Whether serializing an entity leaves the property's own value out. */
function isLeftOutOfAnswers(prototype: object, property: string): boolean {
	const probe = Object.create(prototype, {
		[property]: { value: PROBE_VALUE, enumerable: true, configurable: true, writable: true }
	});
	const answered = instanceToPlain(probe) as Record<string, unknown>;
	return answered[property] === undefined;
}
