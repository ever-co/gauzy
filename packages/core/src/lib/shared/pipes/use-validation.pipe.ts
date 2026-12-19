import { UsePipes, ValidationPipeOptions } from '@nestjs/common';
import { ReservedKeyValidationPipe } from './reserved-key-validation.pipe';

/**
 * Creates and applies a custom validation pipe with optional configuration.
 *
 * This function is a helper for applying NestJS's `ValidationPipe` with custom options
 * to a route or controller. It wraps the `UsePipes` decorator and makes it easier to
 * customize validation behavior. The pipe also refuses, with a 400 naming it, a reserved
 * key it would otherwise drop without a word (see `ReservedKeyValidationPipe`).
 *
 * @param options - Optional `ValidationPipeOptions` to customize the validation behavior.
 * @returns A decorator that applies the `ValidationPipe` with the given options.
 */
export function UseValidationPipe(options?: Partial<ValidationPipeOptions>) {
	return UsePipes(new ReservedKeyValidationPipe(options ?? {}));
}
