import { ValidationArguments, ValidationOptions, registerDecorator } from 'class-validator';
import { roundToScale } from '@gauzy/core';

/** Whether a number is still above zero once rounded to `scale` decimal places, as its column stores it. */
export function isPositiveAtScale(value: unknown, scale: number): boolean {
	if (typeof value !== 'number') {
		return false;
	}
	return roundToScale(value, scale) > 0;
}

/**
 * Accepts a number that stays above zero once rounded to the scale of its column: `@IsPositive()` accepts
 * `0.0000001`, which a column of scale 6 rounds and stores as 0.
 *
 * @param scale The decimal places the column stores.
 * @param validationOptions The usual class-validator options.
 * @returns The property decorator.
 */
export function IsPositiveAtScale(scale: number, validationOptions?: ValidationOptions): PropertyDecorator {
	return function (object: object, propertyName: string | symbol): void {
		registerDecorator({
			name: 'isPositiveAtScale',
			target: object.constructor,
			propertyName: propertyName as string,
			constraints: [scale],
			options: validationOptions,
			validator: {
				validate(value: unknown): boolean {
					return isPositiveAtScale(value, scale);
				},
				defaultMessage(args: ValidationArguments): string {
					return `${args.property} must be above zero once rounded to ${scale} decimal places`;
				}
			}
		});
	};
}
