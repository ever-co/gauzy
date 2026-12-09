// Must stay first: the entities barrel resolves the circular entity imports.
import '../core/entities/internal';

import * as fs from 'fs';
import * as path from 'path';
import * as Handlebars from 'handlebars';
import { LanguagesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { compileMjml } from '../email-template/compile-mjml';
import { EmailService, IOrderConfirmationEmail } from './email.service';

const TEMPLATE_FOLDER = path.join(
	__dirname,
	'..',
	'core',
	'seeds',
	'data',
	'default-email-templates',
	'order-confirmation'
);
const LANGUAGES = ['en', 'bg', 'he', 'ru'];

const CONFIRMATION: IOrderConfirmationEmail = {
	languageCode: LanguagesEnum.ENGLISH,
	email: 'marie@acme.test',
	organizationId: 'org-1',
	tenantId: 'tenant-1',
	orderNumber: 'SO-1042',
	placedAt: '2026-11-28T10:00:00Z',
	customerName: 'Marie Martin',
	currency: 'EUR',
	lines: [
		{ title: 'Oak desk', quantity: '2', amount: '640.00' },
		{ title: 'Desk lamp', quantity: '1', amount: '35.00' }
	],
	subtotal: '675.00',
	discount: '15.50',
	shipping: '9.90',
	tax: '133.88',
	total: '803.28'
};

/** The locals `EmailService.sendOrderConfirmation` hands the template for one order. */
async function localsTheSenderPasses(input: IOrderConfirmationEmail): Promise<Record<string, unknown>> {
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(undefined);
	const send = jest.fn(async (_options: { locals: Record<string, unknown> }) => ({ originalMessage: {} }));
	const service = new EmailService(
		{ save: jest.fn() } as never,
		{ findOneBy: jest.fn() } as never,
		{ findOneBy: jest.fn(async () => ({ id: 'org-1', tenantId: 'tenant-1', name: 'Acme Store' })) } as never,
		{ getEmailInstance: jest.fn(async () => ({ send })) } as never
	);
	await service.sendOrderConfirmation(input);
	return send.mock.calls[0][0].locals;
}

/** One part of the template in one language, rendered as the mail transport renders it. */
async function render(language: string, file: 'html.mjml' | 'subject.hbs', locals: Record<string, unknown>) {
	const source = fs.readFileSync(path.join(TEMPLATE_FOLDER, language, file), 'utf8');
	let hbs = source;
	if (file === 'html.mjml') {
		hbs = (await compileMjml(source)).html;
	}
	return Handlebars.compile(hbs, { noEscape: file === 'subject.hbs' })(locals);
}

/**
 * `order-confirmation`, to the buyer of a confirmed order: the template, in every language it ships in, compiles
 * cleanly and shows the order the sender describes, leaving out the rows the order does not have.
 */
describe('the order-confirmation email template', () => {
	afterAll(() => jest.restoreAllMocks());

	it('ships in every language of the other business emails', () => {
		expect(fs.readdirSync(TEMPLATE_FOLDER).sort()).toEqual([...LANGUAGES].sort());
	});

	it.each(LANGUAGES)('compiles in %s without an MJML error', async (language) => {
		const source = fs.readFileSync(path.join(TEMPLATE_FOLDER, language, 'html.mjml'), 'utf8');

		const { errors } = await compileMjml(source);

		expect(errors).toEqual([]);
	});

	it.each(LANGUAGES)('shows in %s the order number, every line and every total', async (language) => {
		const locals = await localsTheSenderPasses(CONFIRMATION);

		const html = await render(language, 'html.mjml', locals);
		const subject = await render(language, 'subject.hbs', locals);

		expect(subject).toContain('SO-1042');
		expect(subject).toContain('Acme Store');
		for (const shown of ['SO-1042', 'Marie Martin', 'Oak desk', 'Desk lamp', '640.00 EUR', '35.00 EUR']) {
			expect(html).toContain(shown);
		}
		for (const total of ['675.00 EUR', '15.50 EUR', '9.90 EUR', '133.88 EUR', '803.28 EUR']) {
			expect(html).toContain(total);
		}
	});

	it.each(LANGUAGES)('leaves out in %s the discount and delivery rows of an order without them', async (language) => {
		const withAll = await render(language, 'html.mjml', await localsTheSenderPasses(CONFIRMATION));
		const without = await render(
			language,
			'html.mjml',
			await localsTheSenderPasses({ ...CONFIRMATION, discount: null, shipping: null, customerName: null })
		);

		expect(without).not.toContain('15.50 EUR');
		expect(without).not.toContain('9.90 EUR');
		expect(without).not.toContain('Marie Martin');
		expect(without.match(/<tr>/g)?.length).toBe((withAll.match(/<tr>/g)?.length ?? 0) - 2);
	});
});
