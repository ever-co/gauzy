jest.mock('brace', () => ({}));
jest.mock('brace/ext/language_tools', () => ({}));
jest.mock('brace/mode/handlebars', () => ({}));
jest.mock('brace/theme/sqlserver', () => ({}));
jest.mock('brace/theme/tomorrow_night', () => ({}));
jest.mock('ngx-ace-editor-wrapper', () => ({ AceEditorComponent: class {} }));

import { FormBuilder } from '@angular/forms';
import { AccountingTemplatesComponent } from './accounting-templates.component';

const RENDERED = '<style>td{color:red}</style><p style="margin:0" onclick="run()">Total</p><script>run()</script>';
const SHOWN = '<style>td{color:red}</style><p style="margin:0">Total</p>';

describe('AccountingTemplatesComponent preview', () => {
	let component: any;

	beforeEach(() => {
		component = Object.create(AccountingTemplatesComponent.prototype);
		component.form = AccountingTemplatesComponent.buildForm(new FormBuilder());
		component.organization = { id: 'organization-1', name: 'Demo' };
		component.store = { user: { tenantId: 'tenant-1' } };
		component.templateEditor = {};
		// What the page would put in the DOM: `bypassSecurityTrustHtml` changes nothing in the markup it is given.
		component.sanitizer = { bypassSecurityTrustHtml: (html: string) => html };
		component.accountingTemplateService = {
			getTemplate: jest.fn().mockResolvedValue({ mjml: '<mjml></mjml>' }),
			generateTemplatePreview: jest.fn().mockResolvedValue({ html: RENDERED })
		};
	});

	it('shows a saved template without its active content, styles kept', async () => {
		await component.getTemplate();

		expect(component.previewTemplate).toBe(SHOWN);
	});

	it('shows an edited template without its active content', async () => {
		await component.onTemplateChange('<mjml></mjml>');

		expect(component.previewTemplate).toBe(SHOWN);
	});
});
