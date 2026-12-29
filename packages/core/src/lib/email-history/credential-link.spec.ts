import '../core/entities/internal';

import { OPAQUE_EXPORT_MASK, redactForExport } from '../export-import/export-redact.decorator';
import { EmailHistory } from './email-history.entity';

/** The export masks an invitation's token; the email it was sent in keeps its text, without that same token. */
describe('the sent emails of an export', () => {
	const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.c2Ft.c2lnbmVk';
	const exported = (content: string | null) =>
		redactForExport(EmailHistory, Object.assign(new EmailHistory(), { email: 'sam@example.com', content })).content;

	it.each([
		['a plain link', '&'],
		['a link escaped in HTML', '&amp;']
	])('masks the token of %s and keeps the rest of the message', (_label, separator) => {
		const link = `https://app.example.com/#/auth/accept-invite?email=sam%40example.com${separator}token=`;

		expect(exported(`<p>Welcome</p><a href="${link}${TOKEN}">Join</a>`)).toBe(
			`<p>Welcome</p><a href="${link}${OPAQUE_EXPORT_MASK}">Join</a>`
		);
	});

	it('masks an escaped equals sign and a code repeated in the text', () => {
		const body = exported('<a href="https://app.example.com/join?code&#x3D;K7P2QX">Join</a> or type K7P2QX');

		expect(body).not.toContain('K7P2QX');
		expect(body).toContain('or type');
	});

	it('keeps a message without such a link as it is', () => {
		expect(exported('<p>Your timesheet was approved</p>')).toBe('<p>Your timesheet was approved</p>');
		expect(exported(null)).toBeNull();
	});
});
