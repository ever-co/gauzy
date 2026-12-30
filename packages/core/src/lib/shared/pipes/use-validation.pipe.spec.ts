import { ValidationPipe } from '@nestjs/common';
import { PIPES_METADATA } from '@nestjs/common/constants';
import { IsObject, IsOptional } from 'class-validator';
import { ApiException } from '../../core/errors';
import { ReservedKeyValidationPipe } from './reserved-key-validation.pipe';
import { UseValidationPipe } from './use-validation.pipe';

class NoteDTO {
	@IsOptional()
	@IsObject()
	metadata?: Record<string, unknown>;
}

class NoteController {
	@UseValidationPipe({ transform: true, whitelist: true })
	create(): void {
		return undefined;
	}

	@UseValidationPipe()
	update(): void {
		return undefined;
	}
}

function pipeOf(handler: () => void): ValidationPipe {
	const [pipe] = Reflect.getMetadata(PIPES_METADATA, handler) as ValidationPipe[];
	return pipe;
}

describe('UseValidationPipe', () => {
	it('validates with the pipe that refuses a reserved key it would drop, keeping the options given', async () => {
		const pipe = pipeOf(NoteController.prototype.create);
		const body = JSON.parse('{ "metadata": { "toString": "x" } }');

		expect(pipe).toBeInstanceOf(ReservedKeyValidationPipe);
		expect(pipe).toBeInstanceOf(ValidationPipe);
		await expect(pipe.transform(body, { type: 'body', metatype: NoteDTO })).rejects.toMatchObject({
			code: 'VALIDATION_RESERVED_KEY',
			details: { key: 'toString', path: 'metadata.toString', location: 'body' }
		});
	});

	it('keeps toString, which a pipe without options hands on, and refuses constructor, which it deletes', async () => {
		const pipe = pipeOf(NoteController.prototype.update);
		const kept = JSON.parse('{ "metadata": { "toString": "x" } }');
		const deleted = JSON.parse('{ "metadata": { "constructor": "x" } }');

		await expect(pipe.transform(kept, { type: 'body', metatype: NoteDTO })).resolves.toEqual(kept);
		await expect(pipe.transform(deleted, { type: 'body', metatype: NoteDTO })).rejects.toBeInstanceOf(ApiException);
	});
});
