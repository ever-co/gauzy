/**
 * A setting marked `isEncrypted` holds a secret as it was entered. An export archive carries a mask in its place, and
 * importing that archive again leaves the stored secret as it is.
 */
const mockNoDecorator = () => () => undefined;

jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/export-import/export-redact.decorator'),
	ColumnIndex: mockNoDecorator,
	MultiORMColumn: mockNoDecorator,
	MultiORMEntity: mockNoDecorator,
	MultiORMManyToOne: mockNoDecorator,
	TenantOrganizationBaseEntity: class {},
	User: class {}
}));
jest.mock('./plugin-category.entity', () => ({ PluginCategory: class {} }));
jest.mock('./plugin-tenant.entity', () => ({ PluginTenant: class {} }));
jest.mock('./plugin.entity', () => ({ Plugin: class {} }));

import { PluginSetting } from './plugin-setting.entity';

type RedactModule = typeof import('@gauzy/core/src/lib/export-import/export-redact.decorator');

const { omitExportRedactionPlaceholders, redactForExport } = jest.requireActual<RedactModule>(
	'@gauzy/core/src/lib/export-import/export-redact.decorator'
);

const SECRET = 'example-secret-value-1234';

function settingRow(row: Partial<PluginSetting>): Partial<PluginSetting> {
	return { key: 'apiKey', value: SECRET, isEncrypted: true, ...row };
}

describe('a plugin setting in an export archive', () => {
	it('carries nothing of a secret value, not even its length or its end', () => {
		const exported = redactForExport(PluginSetting, settingRow({}));

		expect(exported).toEqual({ key: 'apiKey', value: '********', isEncrypted: true });
	});

	it('masks the value of a row that does not say whether it is a secret', () => {
		const exported = redactForExport(PluginSetting, settingRow({ isEncrypted: undefined }));

		expect(exported.value).toBe('********');
	});

	it('carries the value of any other setting as it is', () => {
		const row = settingRow({ key: 'theme', value: 'dark', isEncrypted: false });

		expect(redactForExport(PluginSetting, row)).toEqual(row);
	});
});

describe('a plugin setting of an archive imported over the stored one', () => {
	it('leaves the stored secret alone when the archive holds its mask', () => {
		const archived = redactForExport(PluginSetting, settingRow({}));

		expect(omitExportRedactionPlaceholders(PluginSetting, archived)).toEqual({ key: 'apiKey', isEncrypted: true });
	});

	it('takes the value of an archive made before values were masked', () => {
		const archived = settingRow({ value: 'value-of-an-older-archive' });

		expect(omitExportRedactionPlaceholders(PluginSetting, archived)).toEqual(archived);
	});

	it('takes a value of asterisks for a setting that is no secret', () => {
		const archived = settingRow({ key: 'mask', value: '****', isEncrypted: false });

		expect(omitExportRedactionPlaceholders(PluginSetting, archived)).toEqual(archived);
	});
});
