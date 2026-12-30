jest.mock('brace', () => ({}));
jest.mock('brace/ext/language_tools', () => ({}));
jest.mock('brace/mode/handlebars', () => ({}));
jest.mock('brace/theme/sqlserver', () => ({}));
jest.mock('brace/theme/tomorrow_night', () => ({}));
jest.mock('ngx-ace-editor-wrapper', () => ({ AceEditorComponent: class {} }));

import { FormBuilder } from '@angular/forms';
import { EmailTemplatesComponent } from './email-templates.component';

const RENDERED = '<style>p{color:red}</style><p style="margin:0" onclick="run()">Hi</p><script>run()</script>';
const SHOWN = '<style>p{color:red}</style><p style="margin:0">Hi</p>';

describe('EmailTemplatesComponent preview', () => {
	let component: any;

	beforeEach(() => {
		component = Object.create(EmailTemplatesComponent.prototype);
		component.form = EmailTemplatesComponent.buildForm(new FormBuilder());
		component.organization = { id: 'organization-1' };
		component.store = { user: { tenantId: 'tenant-1' } };
		component.emailEditor = {};
		component.subjectEditor = {};
		component.toastrService = { danger: jest.fn() };
		// What the page would put in the DOM: `bypassSecurityTrustHtml` changes nothing in the markup it is given.
		component.sanitizer = {
			bypassSecurityTrustHtml: (html: string) => html,
			sanitize: (_context: unknown, html: string) => html
		};
		component.emailTemplateService = {
			getTemplate: jest.fn().mockResolvedValue({ template: '<mjml></mjml>', subject: 'Subject' }),
			generateTemplatePreview: jest.fn().mockResolvedValue({ html: RENDERED })
		};
	});

	it('shows a saved template without its active content, styles kept', async () => {
		await component.getTemplate();

		expect(component.toastrService.danger).not.toHaveBeenCalled();
		expect(component.previewEmail).toBe(SHOWN);
	});

	it('shows an edited body and subject without their active content', async () => {
		await component.onEmailChange('<mjml></mjml>');
		await component.onSubjectChange('Subject');

		expect(component.previewEmail).toBe(SHOWN);
		expect(component.previewSubject).toBe(SHOWN);
	});
});
