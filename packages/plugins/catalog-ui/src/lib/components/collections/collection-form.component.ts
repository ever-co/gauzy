import { ChangeDetectionStrategy, Component, effect, inject, input, output, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { NbButtonModule, NbCheckboxModule, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ID } from '@gauzy/contracts';
import { catalogChange } from '../../common/catalog-request';
import { ICatalogCollection, ICollectionChange, PublicationStatus } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogContextService } from '../../services/catalog-context.service';
import { CatalogInactiveDirective } from '../shared/catalog-inactive.directive';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';
import { ICollectionNode } from './collection-tree';
import { fromFieldTime, momentIn, slugOf, toFieldTime } from './collection-values';

const STATUSES: readonly PublicationStatus[] = Object.values(PublicationStatus);

const STATUS_KEYS: Readonly<Record<PublicationStatus, string>> = {
	[PublicationStatus.DRAFT]: 'CATALOG.STATUS.DRAFT',
	[PublicationStatus.ACTIVE]: 'CATALOG.STATUS.ACTIVE',
	[PublicationStatus.ARCHIVED]: 'CATALOG.STATUS.ARCHIVED'
};

/** A name or a link of nothing but spaces is empty. */
function filledIn({ value }: { value: unknown }): ValidationErrors | null {
	return typeof value === 'string' && value.trim() ? null : { required: true };
}

/**
 * An end before the start leaves no time in which the collection is shown. The moments are compared, not the texts of
 * the fields: two moments of one minute read the same there.
 */
function endsAfterStart(
	{ startsAt, endsAt }: { startsAt?: string; endsAt?: string },
	collection: ICatalogCollection | null
): ValidationErrors | null {
	if (!startsAt || !endsAt) return null;
	return momentIn(endsAt, collection?.endsAt) <= momentIn(startsAt, collection?.startsAt) ? { ends: true } : null;
}

/** What a collection is called, where it stands in the tree and when it is shown. */
@Component({
	selector: 'ngx-collection-form',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		CatalogInactiveDirective,
		CatalogRefusedComponent,
		NbButtonModule,
		NbCheckboxModule,
		NbInputModule,
		NbSelectModule,
		ReactiveFormsModule,
		TranslatePipe
	],
	templateUrl: './collection-form.component.html',
	styleUrl: './collection-form.component.scss'
})
export class CollectionFormComponent {
	private readonly api = inject(CatalogApiService);
	private readonly context = inject(CatalogContextService);

	/** The collection to change; none for a new one. */
	readonly collection = input<ICatalogCollection | null>(null);
	/** Where it may be put. */
	readonly parents = input<readonly ICollectionNode[]>([]);
	/** Where a new collection is put unless another place is chosen. */
	readonly startsUnder = input<ID | null>(null);
	readonly mayEdit = input(false);

	readonly saved = output<ICatalogCollection>();
	readonly canceled = output<void>();

	protected readonly statuses = STATUSES;
	protected readonly statusKeys = STATUS_KEYS;
	protected readonly change = catalogChange();

	protected readonly form = inject(FormBuilder).nonNullable.group(
		{
			name: ['', filledIn],
			slug: ['', filledIn],
			description: [''],
			parentId: [null as ID | null],
			sortOrder: [0, [Validators.required, Validators.min(0), Validators.pattern(/^\d+$/)]],
			status: [PublicationStatus.DRAFT],
			startsAt: [''],
			endsAt: [''],
			isFeatured: [false]
		},
		{ validators: ({ value }) => endsAfterStart(value, this.collection()) }
	);

	/** The collection in the fields, and what they said when it was put there or saved. */
	private filled?: { id: ID | null; text: string };

	constructor() {
		effect(() => {
			const collection = this.collection();
			const startsUnder = this.startsUnder();
			// The list is read again after every save. What was typed since then is not lost with it.
			untracked(() => {
				if (!this.isTypedIn(collection)) this.fill(collection, startsUnder);
			});
		});
		effect(() => {
			// A new collection is opened in a form of its own once it is made, so nothing can be typed until then.
			const isBeingMade = !this.collection() && this.change.saving();
			const isOpen = this.mayEdit() && !isBeingMade;
			untracked(() => (isOpen ? this.form.enable() : this.form.disable()));
		});
	}

	/** The link follows the name of a new collection until somebody types one. */
	protected nameTyped(): void {
		const { name, slug } = this.form.controls;
		if (!this.collection() && !slug.dirty) slug.setValue(slugOf(name.value));
	}

	protected hasProblem(control: 'name' | 'slug' | 'sortOrder'): boolean {
		const { invalid, touched } = this.form.controls[control];
		return invalid && touched;
	}

	protected save(): void {
		if (this.form.invalid) {
			this.form.markAllAsTouched();
			return;
		}
		const collection = this.collection();
		const scope = this.context.scope();
		if (!scope) return;
		const change = this.value(collection);
		const text = this.text();
		const request = collection
			? this.api.updateCollection(collection.id, change)
			: this.api.createCollection(scope, change);
		this.change.run(request, (saved) => {
			if (this.filled && this.filled.id === (collection?.id ?? null)) this.filled.text = text;
			this.saved.emit(saved);
		});
	}

	protected cancel(): void {
		this.fill(this.collection(), this.startsUnder());
		this.canceled.emit();
	}

	private text(): string {
		return JSON.stringify(this.form.getRawValue());
	}

	/** Whether the fields hold something about this collection that is not saved. */
	private isTypedIn(collection: ICatalogCollection | null): boolean {
		return this.filled?.id === (collection?.id ?? null) && this.filled.text !== this.text();
	}

	private value(collection: ICatalogCollection | null): ICollectionChange {
		const { name, slug, description, startsAt, endsAt, ...rest } = this.form.getRawValue();
		return {
			...rest,
			sortOrder: Number(rest.sortOrder),
			name: name.trim(),
			slug: slug.trim(),
			description: description.trim() || null,
			startsAt: fromFieldTime(startsAt, collection?.startsAt),
			endsAt: fromFieldTime(endsAt, collection?.endsAt)
		};
	}

	private fill(collection: ICatalogCollection | null, startsUnder: ID | null): void {
		if (this.filled?.id === (collection?.id ?? null)) this.change.forget();
		else this.change.startOver();
		this.form.reset({
			name: collection?.name ?? '',
			slug: collection?.slug ?? '',
			description: collection?.description ?? '',
			parentId: collection ? (collection.parentId ?? null) : startsUnder,
			sortOrder: collection?.sortOrder ?? 0,
			status: collection?.status ?? PublicationStatus.DRAFT,
			startsAt: toFieldTime(collection?.startsAt),
			endsAt: toFieldTime(collection?.endsAt),
			isFeatured: collection?.isFeatured ?? false
		});
		this.filled = { id: collection?.id ?? null, text: this.text() };
	}
}
