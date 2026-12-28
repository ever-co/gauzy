import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { ValidateBy } from 'class-validator';
import { ATTRIBUTE_NUMBER_LIMIT, ATTRIBUTE_NUMBER_SCALE, isAttributeNumber } from '../item-attribute.rules';

/** A number written as text, which is how GraphQL answers a `Decimal`: `"0.500000"` is 0.5. */
const DECIMAL_TEXT = /^[+-]?\d+(\.\d+)?$/;

/**
 * A number an attribute can keep, sent as a number or as text.
 *
 * The decimals are not checked by `IsNumber({ maxDecimalPlaces })`, which fails instead of refusing when JavaScript
 * writes the number with an exponent, as it does 0.0000001.
 */
export function AttributeNumber(): PropertyDecorator {
	return applyDecorators(
		Transform(({ value }) => (typeof value === 'string' && DECIMAL_TEXT.test(value) ? Number(value) : value)),
		ValidateBy({
			name: 'attributeNumber',
			validator: {
				validate: isAttributeNumber,
				defaultMessage: ({ property }) =>
					`${property} must be a number from -${ATTRIBUTE_NUMBER_LIMIT} to ${ATTRIBUTE_NUMBER_LIMIT} ` +
					`with at most ${ATTRIBUTE_NUMBER_SCALE} decimal places`
			}
		})
	);
}
