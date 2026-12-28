import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { ProjectBillingEnum } from '@gauzy/contracts';
import { projectBillingOptions } from './project-billing-options';

const I18N_DIR = join(__dirname, '../../../../../i18n/assets/i18n');

describe('projectBillingOptions', () => {
	it('offers the three methods the form always had, in their order', () => {
		expect(projectBillingOptions()).toEqual(['RATE', 'FLAT_FEE', 'MILESTONES']);
		expect(projectBillingOptions(null)).toEqual(['RATE', 'FLAT_FEE', 'MILESTONES']);
		expect(projectBillingOptions(ProjectBillingEnum.FLAT_FEE)).toEqual(['RATE', 'FLAT_FEE', 'MILESTONES']);
	});

	it('keeps the method of a project that bills by a retainer, so that saving the form does not change it', () => {
		expect(projectBillingOptions(ProjectBillingEnum.RETAINER)).toEqual([
			'RATE',
			'FLAT_FEE',
			'MILESTONES',
			'RETAINER'
		]);
	});

	it('has a label for each method in every language', () => {
		const files = readdirSync(I18N_DIR).filter((name) => name.endsWith('.json'));
		const missing = files.flatMap((file) => {
			const labels = JSON.parse(readFileSync(join(I18N_DIR, file), 'utf8')).SM_TABLE;
			return Object.values(ProjectBillingEnum)
				.filter((method) => !labels[method])
				.map((method) => `${file}: ${method}`);
		});

		expect(files).toContain('en.json');
		expect(missing).toEqual([]);
	});
});
