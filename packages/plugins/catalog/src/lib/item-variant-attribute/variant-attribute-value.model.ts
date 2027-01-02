import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ID } from '@gauzy/contracts';
import { ItemAttributeKind } from '../item-master.types';

/** What a variant is by one attribute, whatever the kind of the attribute. */
export class VariantAttributeValue {
	@ApiProperty({ type: () => String })
	attributeId: ID;

	@ApiProperty({ type: () => String })
	code: string;

	@ApiProperty({ type: () => String, description: 'The name of the attribute' })
	name: string;

	@ApiProperty({ type: () => String, enum: ItemAttributeKind })
	kind: ItemAttributeKind;

	@ApiPropertyOptional({ type: () => Number, description: 'The value of a range attribute' })
	numericValue?: number;

	@ApiPropertyOptional({ type: () => String, description: 'The value of a text attribute' })
	textValue?: string;

	@ApiPropertyOptional({ type: () => String, description: 'The value of a list attribute' })
	attributeValueId?: ID;

	@ApiPropertyOptional({ type: () => String, description: 'The words of the value of a list attribute' })
	value?: string;

	@ApiPropertyOptional({ type: () => String, description: 'The option through which the variant has a list value' })
	optionId?: ID;
}
