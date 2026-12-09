import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import { IsBoolean, IsOptional, IsUUID, Matches } from 'class-validator';
import { ICustomEmojiCreateInput, ICustomEmojiFindInput, ID } from '@gauzy/contracts';
import { parseToBoolean } from '@gauzy/utils';

/**
 * A shortcode, without its colons: 2 to 64 lowercase letters, digits, `_`, `+` and `-`. Lowercase only, so that the
 * unique key means the same on every database (MySQL compares text without case, PostgreSQL and SQLite with it).
 */
export const CUSTOM_EMOJI_SHORTCODE = /^[a-z0-9_+-]{2,64}$/;

/** The custom emoji of an organization: `GET /custom-emoji?organizationId=&includeArchived=`. */
export class CustomEmojiListQueryDTO implements ICustomEmojiFindInput {
	@ApiProperty({ type: () => String })
	@IsUUID()
	organizationId: ID;

	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => parseToBoolean(value))
	@IsBoolean()
	includeArchived?: boolean;
}

/** A new custom emoji: `POST /custom-emoji`. */
export class CreateCustomEmojiDTO implements ICustomEmojiCreateInput {
	@ApiProperty({ type: () => String })
	@IsUUID()
	organizationId: ID;

	@ApiProperty({ type: () => String, pattern: CUSTOM_EMOJI_SHORTCODE.source })
	@Matches(CUSTOM_EMOJI_SHORTCODE, {
		message: 'A shortcode has 2 to 64 lowercase letters, digits, _, + or -, without colons.'
	})
	shortcode: string;

	/** The image asset uploaded for the picture. */
	@ApiProperty({ type: () => String })
	@IsUUID()
	fileId: ID;
}
