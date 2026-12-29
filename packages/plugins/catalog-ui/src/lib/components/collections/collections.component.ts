import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NbButtonModule, NbDialogService } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { map } from 'rxjs';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { catalogChange, catalogRead } from '../../common/catalog-request';
import { CollectionType, ICatalogCollection, PublicationStatus } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogContextService } from '../../services/catalog-context.service';
import { CatalogInactiveDirective } from '../shared/catalog-inactive.directive';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';
import { CatalogStatusComponent } from '../shared/catalog-status.component';
import { confirmChange } from '../shared/confirm-change';
import { CollectionChannelsComponent } from './collection-channels.component';
import { CollectionFormComponent } from './collection-form.component';
import { CollectionMembersComponent } from './collection-members.component';
import { collectionTree, flatten, ICollectionNode, possibleParents } from './collection-tree';

/** What the address names instead of a collection while a new one is being made. */
const NEW = 'new';

/**
 * The collections of the shop: their tree on one side, and the chosen one with its members and channels on the other.
 * The chosen collection is in the address, so a link leads to it and Back returns to the one before.
 */
@Component({
	selector: 'ngx-collections',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		CatalogInactiveDirective,
		CatalogNoticeComponent,
		CatalogRefusedComponent,
		CatalogStatusComponent,
		CollectionChannelsComponent,
		CollectionFormComponent,
		CollectionMembersComponent,
		NbButtonModule,
		NgTemplateOutlet,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './collections.component.html',
	styleUrl: './collections.component.scss'
})
export class CollectionsComponent {
	private readonly api = inject(CatalogApiService);
	private readonly context = inject(CatalogContextService);
	private readonly router = inject(Router);
	private readonly route = inject(ActivatedRoute);
	private readonly dialogs = inject(NbDialogService);
	private readonly translate = inject(TranslateService);

	protected readonly mayCreate = this.context.may(PermissionsEnum.COLLECTIONS_CREATE);
	protected readonly mayEdit = this.context.may(PermissionsEnum.COLLECTIONS_EDIT);
	protected readonly mayDelete = this.context.may(PermissionsEnum.COLLECTIONS_DELETE);

	protected readonly newAddress = NEW;
	protected readonly read = catalogRead<ICatalogCollection[]>();
	protected readonly change = catalogChange();

	private readonly address = toSignal(
		this.route.queryParamMap.pipe(
			map((query) => ({ collection: query.get('collection'), under: query.get('under') }))
		),
		{ requireSync: true }
	);

	protected readonly tree = computed(() => collectionTree(this.read.answer() ?? []));
	private readonly nodes = computed(() => flatten(this.tree()));

	protected readonly isNew = computed(() => this.address().collection === NEW && this.mayCreate());
	/** Where the collection being made starts. */
	protected readonly newUnder = computed(
		() => this.nodes().find(({ collection }) => collection.id === this.address().under)?.collection.id ?? null
	);
	private readonly chosenNode = computed(
		() => this.nodes().find(({ collection }) => collection.id === this.address().collection) ?? null
	);
	protected readonly chosen = computed(() => this.chosenNode()?.collection ?? null);
	private readonly chosenId = computed(() => this.chosen()?.id ?? null);
	/** The address names a collection that is not there, or not any more. */
	protected readonly isGone = computed(
		() => !!this.address().collection && !this.isNew() && !!this.read.answer() && !this.chosen()
	);
	protected readonly parents = computed(() => possibleParents(this.tree(), this.chosen()?.id ?? null));

	/** Rules decide on some or all of its members; which ones they are, the API does not answer yet. */
	protected readonly hasRules = computed(() => !!this.chosen() && this.chosen()?.type !== CollectionType.MANUAL);
	protected readonly isOnlyRules = computed(() => this.chosen()?.type === CollectionType.RULE_BASED);
	protected readonly isHidden = computed(() => this.chosen()?.status !== PublicationStatus.ACTIVE);

	constructor() {
		effect(() => {
			this.context.scope();
			untracked(() => {
				this.read.clear();
				this.load();
			});
		});
		effect(() => {
			// What is said about one collection is not said about the next.
			this.chosenId();
			untracked(() => this.change.startOver());
		});
	}

	protected load(): void {
		const scope = this.context.scope();
		if (scope) this.read.start(this.api.collections(scope));
	}

	protected isChosen(node: ICollectionNode): boolean {
		return node.collection.id === this.chosen()?.id;
	}

	protected saved(collection: ICatalogCollection): void {
		// Shown at once in its new place; the list read after it carries whatever else changed.
		const others = (this.read.answer() ?? []).filter(({ id }) => id !== collection.id);
		this.read.answer.set([...others, collection]);
		this.load();
		// Only the new one is opened: the person may have gone on to another one while this one was saved.
		if (this.isNew()) this.open(collection.id);
	}

	/** Back to the collection the new one was started from. */
	protected leaveNew(): void {
		if (this.isNew()) this.open(this.newUnder());
	}

	protected remove(collection: ICatalogCollection): void {
		if (this.change.saving()) return;
		const under = this.chosenNode()?.children.length ?? 0;
		confirmChange(this.dialogs, this.translate, {
			titleKey: 'CATALOG.COLLECTIONS.DELETE_TITLE',
			messageKey: under ? 'CATALOG.COLLECTIONS.DELETE_WITH_CHILDREN' : 'CATALOG.COLLECTIONS.DELETE_MESSAGE',
			yesKey: 'BUTTONS.DELETE',
			params: { name: collection.name }
		}).subscribe(() =>
			this.change.run(this.api.deleteCollection(collection.id), () => {
				if (this.chosen()?.id === collection.id) this.open(null);
				this.load();
			})
		);
	}

	private open(collectionId: ID | null): void {
		void this.router.navigate([], { relativeTo: this.route, queryParams: { collection: collectionId } });
	}
}
