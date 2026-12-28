import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { BaseQueryDTO } from '@gauzy/core';

/** The language a read answers in. */
export class ItemLanguageDTO {
	@ApiPropertyOptional({
		type: () => String,
		maxLength: 8,
		description: 'Answers in this language where a translation exists, and in the default language elsewhere'
	})
	@IsOptional()
	@IsString()
	@MaxLength(8)
	readonly language?: string;
}

/** A page of records, in one language. */
export class ItemLanguageQueryDTO<T = any> extends BaseQueryDTO<T> {
	@ApiPropertyOptional({
		type: () => String,
		maxLength: 8,
		description: 'Answers in this language where a translation exists, and in the default language elsewhere'
	})
	@IsOptional()
	@IsString()
	@MaxLength(8)
	readonly language?: string;
}
