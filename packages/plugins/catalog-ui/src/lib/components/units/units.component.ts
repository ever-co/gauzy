import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core';
import { NbButtonModule, NbDialogService } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { filter, forkJoin, map } from 'rxjs';
import { IUnit, PermissionsEnum } from '@gauzy/contracts';
import { CatalogChange, catalogRead } from '../../common/catalog-request';
import { IUnitFamily } from '../../models/catalog.model';
import { CatalogContextService } from '../../services/catalog-context.service';
import { UnitApiService } from '../../services/unit-api.service';
import { CatalogInactiveDirective } from '../shared/catalog-inactive.directive';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';
import { confirmChange } from '../shared/confirm-change';
import { UnitFormDialogComponent } from './unit-form-dialog.component';
import { plainFactor } from './unit-values';

interface IUnitRow {
	unit: IUnit;
	factor: string;
	/** Not for a unit the app itself works with, nor for the one its family is measured in. */
	mayArchive: boolean;
}

interface IFamilyRows {
	family: IUnitFamily;
	reference: IUnit | null;
	rows: IUnitRow[];
}

/** The units items are counted, weighed and measured in, family by family, smallest first. */
@Component({
	selector: 'ngx-catalog-units',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [CatalogInactiveDirective, CatalogNoticeComponent, CatalogRefusedComponent, NbButtonModule, TranslatePipe],
	templateUrl: './units.component.html',
	styleUrl: './units.component.scss'
})
export class UnitsComponent {
	private readonly api = inject(UnitApiService);
	private readonly context = inject(CatalogContextService);
	private readonly dialogs = inject(NbDialogService);
	private readonly translate = inject(TranslateService);

	protected readonly mayEdit = this.context.may(PermissionsEnum.UNITS_EDIT);
	protected readonly read = catalogRead<{ families: IUnitFamily[]; units: IUnit[] }>();
	protected readonly change = new CatalogChange();

	protected readonly families = computed<IFamilyRows[]>(() => {
		const { families, units } = this.read.answer() ?? { families: [], units: [] };
		return [...families]
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((family) => {
				const own = units
					.filter(({ categoryId }) => categoryId === family.id)
					.sort((a, b) => Number(a.factor) - Number(b.factor) || a.name.localeCompare(b.name));
				return {
					family,
					reference: own.find(({ isReference }) => isReference) ?? null,
					rows: own.map((unit) => ({
						unit,
						factor: plainFactor(unit.factor),
						mayArchive: !unit.isReference && !unit.isSystem
					}))
				};
			});
	});

	constructor() {
		effect(() => {
			this.context.scope();
			untracked(() => {
				this.read.clear();
				this.change.forget();
				this.load();
			});
		});
	}

	protected load(): void {
		const scope = this.context.scope();
		if (!scope) return;
		this.read.start(
			forkJoin([this.api.families(scope), this.api.units(scope)]).pipe(
				map(([families, units]) => ({ families, units }))
			)
		);
	}

	/** Opens the form for a new unit of the family, or for one of its units. */
	protected edit({ family, reference }: IFamilyRows, unit: IUnit | null = null): void {
		const scope = this.context.scope();
		if (!scope) return;
		this.dialogs
			.open(UnitFormDialogComponent, {
				context: { scope, family, reference, unit },
				// A click beside the dialog does not close it, so what was typed is not lost.
				closeOnBackdropClick: false
			})
			.onClose.pipe(filter(Boolean))
			.subscribe(() => this.load());
	}

	protected archive({ unit }: IUnitRow): void {
		if (this.change.saving()) return;
		confirmChange(this.dialogs, this.translate, {
			titleKey: 'CATALOG.UNITS.ARCHIVE_TITLE',
			messageKey: 'CATALOG.UNITS.ARCHIVE_MESSAGE',
			yesKey: 'BUTTONS.ARCHIVE',
			params: { unit: unit.name }
		}).subscribe(() => this.change.run(this.api.archive(unit.id as string), () => this.load()));
	}
}
