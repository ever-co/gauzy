import { BadRequestException } from '@nestjs/common';
import { ItemAttributeKind } from '../item-master.types';

/** The decimal places a range attribute and its values are kept with. */
export const ATTRIBUTE_NUMBER_SCALE = 6;

/** The largest number, above and below zero, whose every decimal place is still exact when it is computed with. */
export const ATTRIBUTE_NUMBER_LIMIT = 9_000_000_000;

/** The numbers a range attribute allows: from the minimum to the maximum, in steps counted from the minimum. */
export interface IAttributeRange {
	rangeMin?: number | null;
	rangeMax?: number | null;
	rangeStep?: number | null;
}

/** The attribute a value is checked against. */
export interface IAttributeRule extends IAttributeRange {
	name: string;
	kind: ItemAttributeKind;
}

/** What a write states about the value of a range or a text attribute; null clears it. */
export interface IAttributeValueInput {
	numericValue?: number | null;
	textValue?: string | null;
}

/** The number in units of its last decimal place, where sums and remainders are exact. */
function inSmallestUnits(value: number): number {
	return Math.round(Number(value) * 10 ** ATTRIBUTE_NUMBER_SCALE);
}

/** Whether a value is a number that is kept exactly: within the limit, and with no more decimals than are kept. */
export function isAttributeNumber(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Math.abs(value) <= ATTRIBUTE_NUMBER_LIMIT &&
		Number(value.toFixed(ATTRIBUTE_NUMBER_SCALE)) === value
	);
}

function isStated(value: unknown): boolean {
	return value !== undefined && value !== null;
}

/**
 * Refuses a range no value can be checked against.
 *
 * @throws BadRequestException When a bound is missing, the bounds are swapped, or the step is not above zero.
 */
export function assertRange({ rangeMin, rangeMax, rangeStep }: IAttributeRange): void {
	if (!isStated(rangeMin) || !isStated(rangeMax)) {
		throw new BadRequestException('A range attribute needs a minimum and a maximum.');
	}
	if (inSmallestUnits(rangeMin) > inSmallestUnits(rangeMax)) {
		throw new BadRequestException('The minimum of the range is above its maximum.');
	}
	if (isStated(rangeStep) && inSmallestUnits(rangeStep) <= 0) {
		throw new BadRequestException('The step of the range has to be above zero.');
	}
}

/**
 * Whether a range allows a number.
 *
 * @returns The reason it does not, or undefined when it does.
 */
export function refusedByRange(value: number, { rangeMin, rangeMax, rangeStep }: IAttributeRange): string | undefined {
	const number = inSmallestUnits(value);
	const min = inSmallestUnits(rangeMin);

	if (number < min || number > inSmallestUnits(rangeMax)) {
		return `is not between ${Number(rangeMin)} and ${Number(rangeMax)}`;
	}
	if (isStated(rangeStep) && (number - min) % inSmallestUnits(rangeStep) !== 0) {
		return `is not a step of ${Number(rangeStep)} from ${Number(rangeMin)}`;
	}
	return undefined;
}

/**
 * The value of a range or a text attribute, as a variant keeps it: a number the range allows, or a text.
 *
 * @throws BadRequestException When the attribute does not allow the value, or has another kind of value.
 */
export function checkedAttributeValue(
	attribute: IAttributeRule,
	{ numericValue, textValue }: IAttributeValueInput
): { numericValue: number | null; textValue: string | null } {
	const text = typeof textValue === 'string' ? textValue.trim() : '';

	switch (attribute.kind) {
		case ItemAttributeKind.RANGE: {
			if (!isStated(numericValue) || text) {
				throw new BadRequestException(`State a number for "${attribute.name}".`);
			}
			const refusal = refusedByRange(numericValue, attribute);
			if (refusal) {
				throw new BadRequestException(`"${attribute.name}": ${numericValue} ${refusal}.`);
			}
			return { numericValue, textValue: null };
		}
		case ItemAttributeKind.TEXT:
			if (!text || isStated(numericValue)) {
				throw new BadRequestException(`State a text for "${attribute.name}".`);
			}
			return { numericValue: null, textValue: text };
		default:
			throw new BadRequestException(
				`"${attribute.name}" has a list of values: a variant has one of them as its option.`
			);
	}
}
