import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { ProjectBillingEnum, ProjectStatusEnum } from '@gauzy/contracts';
import { EditEmployeeProjectsComponent } from './edit-employee-projects.component';

const I18N_DIR = join(__dirname, '../../../../../../../../../packages/ui-core/i18n/assets/i18n');

/** The label the page shows for a key, as each language file holds it. */
function labelIn(file: string, key: string): unknown {
	const dictionary = JSON.parse(readFileSync(join(I18N_DIR, file), 'utf8'));
	return key.split('.').reduce((labels, part) => labels?.[part], dictionary);
}

describe('EditEmployeeProjectsComponent labels', () => {
	const component = EditEmployeeProjectsComponent as unknown as {
		statusOf(status?: string): { key: string } | null;
		billingKeyOf(billing?: ProjectBillingEnum): string | null;
	};
	const files = readdirSync(I18N_DIR).filter((name) => name.endsWith('.json'));

	it('names every project status and billing method in every language', () => {
		const keys = [
			...Object.values(ProjectStatusEnum).map((status) => component.statusOf(status)?.key ?? status),
			...Object.values(ProjectBillingEnum).map((billing) => component.billingKeyOf(billing) ?? billing)
		];
		const missing = files.flatMap((file) =>
			keys.filter((key) => typeof labelIn(file, key) !== 'string').map((key) => `${file}: ${key}`)
		);

		expect(files).toContain('en.json');
		expect(missing).toEqual([]);
	});

	it('shows no status for one it does not know', () => {
		expect(component.statusOf('on-the-moon')).toBeNull();
	});
});
