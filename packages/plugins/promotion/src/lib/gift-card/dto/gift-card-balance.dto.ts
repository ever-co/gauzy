import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

/** Trims a string; anything else is left as it came, so `@IsString` refuses it. */
const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/**
 * The body of `POST /gift-cards/balance`: the code a caller holds and, for a card that carries one, its PIN.
 *
 * `GET /gift-cards/balance` takes the same two values as query parameters, which puts a redeemable code and its
 * second factor in the URL, where access logs, proxies and browser history keep them. This body carries them
 * instead. The bounds are the card's own: a code of at most 64 characters, a PIN of at most 255.
 */
export class GiftCardBalanceDTO {
	/** The code printed on the card. The lookup ignores its case. */
	@ApiProperty({ type: () => String, minLength: 1, maxLength: 64 })
	@Transform(trimmed)
	@IsString()
	@IsNotEmpty()
	@MaxLength(64)
	readonly code: string;

	/** The second factor, for a card that carries one: compared with its stored digest, never read back. */
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	readonly pin?: string;
}
