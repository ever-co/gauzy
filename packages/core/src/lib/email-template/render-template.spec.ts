import { BadRequestException } from '@nestjs/common';
import * as Handlebars from 'handlebars';
import { AccountingTemplateService } from '../accounting-template/accounting-template.service';
import { EmailTemplateGeneratePreviewQuery } from './queries/email-template.generate-preview.query';
import { EmailTemplateGeneratePreviewHandler } from './queries/handlers/email-template.generate-preview.handler';
import { renderTemplate } from './render-template';

/** A loop over `list` nested so deeply that it would run for years. */
function nestedLoops(list: string): string {
	const depth = 60;
	return `{{#each @root.${list}}}`.repeat(depth) + '{{/each}}'.repeat(depth);
}

describe('rendering a template somebody wrote', () => {
	it('fills in the values as before', () => {
		const template = Handlebars.compile('{{#each names}}Hello {{this}}. {{/each}}');

		expect(renderTemplate(template, { names: ['Ann', 'Bo & Co'] })).toBe('Hello Ann. Hello Bo &amp; Co. ');
	});

	it('gives up on loops that multiply', () => {
		const template = Handlebars.compile(nestedLoops('list'));

		expect(() => renderTemplate(template, { list: [1, 2] })).toThrow(BadRequestException);
	});

	it('gives up on parts that call each other', () => {
		const parts = Array.from({ length: 60 }, (_, index) => {
			const next = `{{> part${index + 1}}}`;
			return `{{#*inline "part${index}"}}${next}${next}{{/inline}}`;
		});
		const source = `${parts.join('')}{{#*inline "part60"}}{{/inline}}{{> part0}}`;

		expect(() => renderTemplate(Handlebars.compile(source), {})).toThrow(BadRequestException);
	});

	it('passes on what the template itself fails with', () => {
		const template = Handlebars.compile('{{> missing}}');

		expect(() => renderTemplate(template, {})).toThrow('missing');
	});

	it('limits the preview of an email template', async () => {
		const configService = { get: () => 'https://app.example.com' };
		const handler = new EmailTemplateGeneratePreviewHandler(configService as never);
		const preview = (source: string) => handler.execute(new EmailTemplateGeneratePreviewQuery(source));

		await expect(preview(nestedLoops('projects'))).rejects.toThrow(BadRequestException);
		await expect(preview('{{#each projects}}{{this}} {{/each}}')).resolves.toMatchObject({
			html: expect.stringContaining('Gauzy Web Site')
		});
	});

	it('limits the preview of an invoice, estimate or receipt template', async () => {
		const service: AccountingTemplateService = Object.create(AccountingTemplateService.prototype);
		const request = { data: nestedLoops('invoiceItems'), organization: 'Northwind' };

		await expect(service.generatePreview({ request })).rejects.toThrow(BadRequestException);
	});
});
