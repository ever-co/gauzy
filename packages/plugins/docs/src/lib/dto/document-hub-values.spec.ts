/**
 * The drive adds a kind, a source and two share levels to the document contracts. The routes of the Documents hub take
 * the values they took before, and answer a refused one with the same message.
 *
 * `@gauzy/core` boots the whole application graph on import, so its DTO bases are stubbed, as in
 * `document-dto-surface.spec.ts`.
 */
jest.mock('@gauzy/core', () => ({ TenantOrganizationBaseDTO: class {}, BaseQueryDTO: class {} }));
jest.mock('../entities/document.entity', () => ({ Document: class {} }));

import { Type } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateDocumentDTO } from './create-document.dto';
import { CreateDocumentShareDTO, UpdateDocumentShareDTO } from './document-share.dto';
import { GetDocumentsQueryDTO } from './get-documents-query.dto';
import { UploadDocumentsDTO } from './upload-documents.dto';

/** What the validation answers for one property of a request. */
async function messagesFor(dto: Type<object>, property: string, value: unknown): Promise<string[]> {
	const errors = await validate(plainToInstance(dto, { [property]: value }));
	const ofProperty = errors.filter((error) => error.property === property);
	return ofProperty.flatMap((error) => Object.values(error.constraints ?? {}));
}

const KINDS = ['FOLDER', 'PAGE', 'FILE'];
const SOURCES = ['UPLOAD', 'EDITOR', 'CHAT', 'EMAIL', 'INTEGRATION', 'SYSTEM', 'IMPORT'];
const LEVELS = ['VIEW', 'COMMENT', 'EDIT'];

describe('the values the Documents routes take', () => {
	it.each<[string, Type<object>, string, string[], string[]]>([
		['a new document', CreateDocumentDTO, 'kind', KINDS, ['LINK']],
		['an upload', UploadDocumentsDTO, 'source', SOURCES, ['GUEST']],
		['a new share', CreateDocumentShareDTO, 'access', LEVELS, ['UPLOAD', 'MANAGE']],
		['a changed share', UpdateDocumentShareDTO, 'access', LEVELS, ['UPLOAD', 'MANAGE']]
	])('are the ones of before for %s', async (_name, dto, property, taken, refused) => {
		for (const value of taken) {
			expect(await messagesFor(dto, property, value)).toEqual([]);
		}
		for (const value of [...refused, 'OTHER']) {
			expect(await messagesFor(dto, property, value)).toEqual([
				`${property} must be one of the following values: ${taken.join(', ')}`
			]);
		}
	});

	it.each([
		['kind', KINDS, 'LINK'],
		['source', SOURCES, 'GUEST']
	])('are the ones of before for the %s filter of the list', async (property, taken, refused) => {
		expect(await messagesFor(GetDocumentsQueryDTO, property, taken.join(','))).toEqual([]);
		expect(await messagesFor(GetDocumentsQueryDTO, property, [taken[0], refused])).toEqual([
			`each value in ${property} must be one of the following values: ${taken.join(', ')}`
		]);
	});
});
