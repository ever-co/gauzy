import { registerDecorator, ValidationOptions } from 'class-validator';
import { isUUID } from 'class-validator';
import { IOrganizationSprintPlannedHours } from '@gauzy/contracts';

/** [GARD] The most hours one person can be planned for in one sprint: a guard against typos, not a policy. */
export const MAX_PLANNED_HOURS = 1000;

/**
 * [GARD] Whether a value is a sprint's planned hours: an object of employee ids (UUIDs) to finite numbers from 0 to
 * {@link MAX_PLANNED_HOURS}. `null` and `undefined` are left to `@IsOptional`.
 */
export function isPlannedHours(value: unknown): value is IOrganizationSprintPlannedHours {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
	const entries = Object.entries(value as Record<string, unknown>);
	if (entries.length > 500) return false;
	return entries.every(
		([employeeId, hours]) =>
			isUUID(employeeId) &&
			typeof hours === 'number' &&
			Number.isFinite(hours) &&
			hours >= 0 &&
			hours <= MAX_PLANNED_HOURS
	);
}

/**
 * [GARD] Planned hours, rounded to a quarter of an hour, without the people planned for 0 hours or none: what is
 * stored. `null` when nobody is left.
 */
export function normalizePlannedHours(
	value: IOrganizationSprintPlannedHours | null | undefined
): IOrganizationSprintPlannedHours | null {
	if (!value) return null;
	const kept = Object.entries(value)
		.map(([employeeId, hours]) => [employeeId, Math.round(hours * 4) / 4] as const)
		.filter(([, hours]) => hours > 0);
	return kept.length ? Object.fromEntries(kept) : null;
}

/** [GARD] Validates a sprint's planned hours (see {@link isPlannedHours}). */
export function IsPlannedHours(options?: ValidationOptions): PropertyDecorator {
	return (target: object, propertyName: string | symbol) =>
		registerDecorator({
			name: 'isPlannedHours',
			target: target.constructor,
			propertyName: String(propertyName),
			options: {
				message: `plannedHours must map employee ids to hours from 0 to ${MAX_PLANNED_HOURS}`,
				...options
			},
			validator: { validate: (value: unknown) => isPlannedHours(value) }
		});
}
