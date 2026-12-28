import { EmployeeSettingTypeEnum } from '@gauzy/contracts';
import { EmployeeSettingTypeTransformerPipe } from './employee-setting-type-transformer.pipe';

describe('EmployeeSettingTypeTransformerPipe', () => {
	const transformer = new EmployeeSettingTypeTransformerPipe();

	it.each([
		[EmployeeSettingTypeEnum.NORMAL, 0],
		[EmployeeSettingTypeEnum.TASK_VIEWS, 1],
		[EmployeeSettingTypeEnum.CUSTOM, 2],
		[EmployeeSettingTypeEnum.DOCS_VIEWS, 3]
	])('stores %s as %i and reads it back', (type, stored) => {
		expect(transformer.to(type)).toBe(stored);
		expect(transformer.from(stored)).toBe(type);
	});

	it('gives every type a number of its own', () => {
		const stored = Object.values(EmployeeSettingTypeEnum).map((type) => transformer.to(type));

		expect(new Set(stored).size).toBe(stored.length);
	});

	it('reads a row without a type, or with one it does not know, as a normal setting', () => {
		expect(transformer.from(null)).toBe(EmployeeSettingTypeEnum.NORMAL);
		expect(transformer.from(99)).toBe(EmployeeSettingTypeEnum.NORMAL);
	});
});
