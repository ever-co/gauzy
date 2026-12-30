import { NO_ERRORS_SCHEMA, Pipe, PipeTransform } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NbCheckboxComponent, NbCheckboxModule } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { ExportAllService, Store } from '@gauzy/ui-core/core';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { By } from '@angular/platform-browser';
import { of } from 'rxjs';
import { ExportComponent } from './export.component';

jest.mock('file-saver', () => ({ saveAs: jest.fn() }));

@Pipe({ name: 'translate', standalone: false })
class KeyPipe implements PipeTransform {
	transform(key: string): string {
		return key;
	}
}

/**
 * #10184: the API registers `payroll_run` and `payroll_item` for export, but a selection sends the server only the
 * tables this page lists (`GET /export/filter`), so a table missing here cannot be picked on its own.
 */
describe('ExportComponent — payroll', () => {
	const I18N_DIR = join(__dirname, '../../../../../../../packages/ui-core/i18n/assets/i18n');

	/** The page with its tables built and every label read back as its key, then "All entities" ticked, as on load. */
	const page = (): ExportComponent => {
		const component = Object.create(ExportComponent.prototype) as ExportComponent;
		(component as any).translateService = { instant: (key: string) => key };
		component.getEntities();
		component.onCheckboxChangeAll(true);
		return component;
	};

	it('offers payroll runs with their lines, selected by default', () => {
		const component = page();

		const payroll = component.entities.find((entity) => entity.value === 'payroll_run');

		expect(payroll).toMatchObject({ name: 'MENU.IMPORT_EXPORT.PAYROLL_RUN', isGroup: true, checked: true });
		expect(payroll.entities.map(({ name, value }) => ({ name, value }))).toEqual([
			{ name: 'MENU.IMPORT_EXPORT.PAYROLL_ITEM', value: 'payroll_item' }
		]);
		expect(component.selectedEntities).toEqual(expect.arrayContaining(['payroll_run', 'payroll_item']));
	});

	it('leaves payroll out when its group is unticked', () => {
		const component = page();
		const payroll = component.entities.find((entity) => entity.value === 'payroll_run');

		component.onCheckboxChange(false, payroll);

		expect(component.selectedEntities).not.toContain('payroll_run');
		expect(component.selectedEntities).not.toContain('payroll_item');
		// and the rest of the selection is untouched
		expect(component.selectedEntities).toContain('payment');
	});

	it('labels payroll in every language', () => {
		// The app's missing-translation handler shows the key itself, so a missing label fails nowhere else.
		const dictionaries = readdirSync(I18N_DIR).filter((file) => file.endsWith('.json'));
		expect(dictionaries.length).toBeGreaterThan(1);

		for (const file of dictionaries) {
			const labels = JSON.parse(readFileSync(join(I18N_DIR, file), 'utf8'))?.MENU?.IMPORT_EXPORT ?? {};
			for (const key of ['PAYROLL_RUN', 'PAYROLL_ITEM']) {
				expect({ file, key, label: typeof labels[key] === 'string' && labels[key].trim() !== '' }).toEqual({
					file,
					key,
					label: true
				});
			}
		}
	});
});

/** The page lists about a third of the tables, and "All entities" used to download the listed ones alone. */
describe('ExportComponent: all entities', () => {
	const I18N_DIR = join(__dirname, '../../../../../../../packages/ui-core/i18n/assets/i18n');

	const page = () => {
		const exportAll = {
			downloadAllTables: jest.fn(() => of(new Blob())),
			downloadSpecificTable: jest.fn((_names: string[]) => of(new Blob()))
		};
		const component = new ExportComponent(
			exportAll as any,
			{ instant: (key: string) => key, onLangChange: of() } as any,
			{} as any
		);
		component.ngOnInit();
		return { component, exportAll };
	};

	const entityOf = (component: ExportComponent, value: string) =>
		component.entities.find((entity) => entity.value === value);

	it('downloads every table of the server while everything is ticked', () => {
		const { component, exportAll } = page();

		component.onSubmit();

		expect(component.checkedAll).toBe(true);
		expect(exportAll.downloadAllTables).toHaveBeenCalledTimes(1);
		expect(exportAll.downloadSpecificTable).not.toHaveBeenCalled();
		expect(component.loading).toBe(false);
	});

	it('downloads the chosen tables alone once one is unticked', () => {
		const { component, exportAll } = page();

		component.onCheckboxChange(false, entityOf(component, 'country'));
		component.onSubmit();

		expect(component.checkedAll).toBe(false);
		expect(exportAll.downloadAllTables).not.toHaveBeenCalled();
		const [names] = exportAll.downloadSpecificTable.mock.calls[0];
		expect(names).toContain('currency');
		expect(names).not.toContain('country');
	});

	it('unticks "All entities" for one line of a group as well', () => {
		const { component } = page();
		const [payrollItem] = entityOf(component, 'payroll_run').entities;

		component.onCheckboxChange(false, payrollItem);

		expect(component.checkedAll).toBe(false);
		expect(component.selectedEntities).toContain('payroll_run');
		expect(component.selectedEntities).not.toContain('payroll_item');
	});

	it('ticks "All entities" again when the last missing table is ticked', () => {
		const { component } = page();
		const country = entityOf(component, 'country');

		component.onCheckboxChange(false, country);
		component.onCheckboxChange(true, country);

		expect(component.checkedAll).toBe(true);
	});

	it('selects nothing after "All entities" is unticked', () => {
		const { component } = page();

		component.onCheckboxChangeAll(false);

		expect(component.checkedAll).toBe(false);
		expect(component.selectedEntities).toEqual([]);
	});

	it('shows a line of a group ticked again once "All entities" is ticked', () => {
		TestBed.configureTestingModule({
			imports: [NbCheckboxModule],
			declarations: [ExportComponent, KeyPipe],
			providers: [
				{ provide: ExportAllService, useValue: {} },
				{ provide: Store, useValue: {} },
				{ provide: TranslateService, useValue: { instant: (key: string) => key, onLangChange: of() } }
			],
			schemas: [NO_ERRORS_SCHEMA]
		});
		const fixture = TestBed.createComponent(ExportComponent);
		fixture.detectChanges();
		const boxes = fixture.debugElement.queryAll(By.directive(NbCheckboxComponent));
		const boxOf = (label: string): NbCheckboxComponent =>
			boxes.find((box) => box.nativeElement.textContent.trim() === label).componentInstance;
		const allEntities = boxOf('MENU.IMPORT_EXPORT.ALL_ENTITIES');
		const payrollItem = boxOf('MENU.IMPORT_EXPORT.PAYROLL_ITEM');
		const tick = (box: NbCheckboxComponent, checked: boolean) => {
			box.checked = checked;
			box.checkedChange.emit(checked);
			fixture.detectChanges();
		};

		tick(payrollItem, false);
		expect(allEntities.checked).toBe(false);

		tick(allEntities, true);
		expect(payrollItem.checked).toBe(true);
	});

	it('says in every language that the whole archive holds private messages', () => {
		const dictionaries = readdirSync(I18N_DIR).filter((file) => file.endsWith('.json'));
		const withoutTheSentence = dictionaries.filter((file) => {
			const labels = JSON.parse(readFileSync(join(I18N_DIR, file), 'utf8'))?.MENU?.IMPORT_EXPORT ?? {};
			return !labels.EXPORT_PRIVATE_MESSAGES?.trim();
		});

		expect(dictionaries.length).toBeGreaterThan(1);
		expect(withoutTheSentence).toEqual([]);
	});
});
