/**
 * GraphQL resolver of the StockAdjustment resource.
 *
 * It delegates to the same service the REST controller uses, so both protocols answer from one
 * implementation and a permission declared here is the permission the REST route carries. The
 * resolver is schema-first, matching the platform’s existing resolvers: the schema literal declares
 * the types and this class binds them to the service.
 */
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import { IPagination, PermissionsEnum } from '@gauzy/contracts';
import {
	FEATURE_GRAPHQL,
	FeatureFlagGuard,
	GraphqlConnection,
	IConnectionPageSelection,
	Idempotent,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UseValidationPipe,
	Versioned,
	connectionFromOffsetPage,
	resolveConnectionWindow
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { FEATURE_INVENTORY } from './../inventory.features';
import { InventoryPermission } from './../inventory.permissions';
import { StockAdjustmentStatus } from './../inventory.enums';
import { StockAdjustment } from './../stock-adjustment/stock-adjustment.entity';
import { StockAdjustmentService } from './../stock-adjustment/stock-adjustment.service';
import { CreateStockAdjustmentInputDTO } from './../stock-adjustment/dto';
import { STOCK_LEVEL_VERSION_TARGET } from './../stock-level/stock-level.types';

/**
 * **The gate is the catalogue's.** `FeatureFlagGuard` is appended to the guard chain this resolver
 * already carried, and the code it reads is `FEATURE_GRAPHQL` — the commerce catalogue's entry for "the
 * GraphQL endpoint and its resolvers, under the same guards and permissions as REST". The code is
 * imported rather than restated because the value has to agree with the catalogue's `code` and nothing
 * checks one string against another: a literal that drifted names a code no catalogue row carries, which
 * the guard resolves as disabled, so every field here would answer `Cannot query field <name>` for every
 * caller with nothing red anywhere. One statement on the class puts every field behind it, and a tenant
 * that switched the capability off is answered the refusal a disabled capability's routes answer with a
 * 404.
 */
@Resolver('StockAdjustment')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_GRAPHQL)
@FeatureFlag(FEATURE_INVENTORY)
@Permissions(InventoryPermission.STOCK_VIEW as PermissionsEnum)
export class StockAdjustmentResolver {
	constructor(private readonly service: StockAdjustmentService) {}

	/**
	 * Manual correction instructions, as a page a cursor can walk.
	 *
	 * **The window is read in the store, not sliced here.** `findAdjustments` is a wrapper over
	 * `paginate`, and `paginate` reads a stated `skip` as a page *number* — it multiplies it by `take`
	 * before the query runs — so a row offset handed to it would answer a different page than the cursor
	 * named: a walk that repeats instructions and skips others, with nothing red anywhere. The service's
	 * own row-offset read is `findAll`, which is what a connection's window states, so the page and its
	 * `totalCount` come from one query and the count is the size of the filtered set rather than of the
	 * page.
	 */
	@Query('stockAdjustments')
	@Permissions(InventoryPermission.STOCK_VIEW as PermissionsEnum)
	@Versioned({ write: false })
	async stockAdjustments(
		@Args('warehouseId') warehouseId: string,
		@Args('variantId') variantId: string,
		@Args('status') status: StockAdjustmentStatus,
		@Args('page', { type: () => Object, nullable: true }) page?: IConnectionPageSelection,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean
	): Promise<GraphqlConnection<StockAdjustment>> {
		const { skip, take } = resolveConnectionWindow(page);
		const listing = (await this.service.findAll({
			where: { warehouseId, variantId, status },
			// Newest first, closed by the row's identity: the page is cut with LIMIT/OFFSET and its cursors are
			// offsets, so an order with ties lets the store arrange them differently on the next page.
			order: { createdAt: 'DESC', id: 'DESC' },
			skip,
			take,
			...(withDeleted ? { withDeleted: true } : {})
		})) as IPagination<StockAdjustment>;

		return connectionFromOffsetPage(listing, skip);
	}

	/**
	 * Reads one instruction by id.
	 *
	 * The route it mirrors is `GET /stock-adjustments/:id`, which this resource's controller declares
	 * and which calls the same `findOneByIdString(id)` below. The permission is the one that route
	 * runs under: the handler states none of its own, so `PermissionGuard` resolves the controller's
	 * class-level `STOCK_VIEW` — the read grant, stated here rather than inherited, so a reader of
	 * either surface sees the same requirement.
	 *
	 * The answer is nullable because a miss is the row's absence rather than a refusal, which is how
	 * the sibling node queries of this package answer one.
	 *
	 * @param id The adjustment to read.
	 * @returns The adjustment, or null when no such row is visible to the caller.
	 */
	@Query('stockAdjustment')
	@Permissions(InventoryPermission.STOCK_VIEW as PermissionsEnum)
	@Versioned({ write: false })
	async stockAdjustment(@Args('id') id: string): Promise<any> {
		return await this.service.findOneByIdString(id);
	}

	/**
	 * Drafts a manual correction: `POST /stock-adjustments` over GraphQL.
	 *
	 * It runs the route's validation under the route's pipe options: the route's `CreateStockAdjustmentDTO`
	 * rules, without the scope members (`CreateStockAdjustmentInputDTO` says why). The schema's input type
	 * cannot say that the location and the variant are UUIDs, that the type is one the ledger knows, or that
	 * the reason code and the reason fit their columns. Without the pipe this field accepted a draft the
	 * route refuses. Every member the input type declares is one the DTO validates, so the whitelist strips
	 * nothing a caller can send.
	 *
	 * @param input The draft, validated as the route validates its body.
	 * @returns The drafted instruction, numbered and in `DRAFT`.
	 */
	@Mutation('adjustStock')
	@Permissions(InventoryPermission.STOCK_EDIT as PermissionsEnum)
	@UseValidationPipe({ transform: true, whitelist: true })
	async adjustStock(@Args('input') input: CreateStockAdjustmentInputDTO): Promise<any> {
		return await this.service.createAdjustment(input as any);
	}

	/**
	 * Applies a drafted correction and writes its ledger row.
	 *
	 * The same operation the REST route serves, with the same version convention and the same key
	 * scope: the version the caller read is required — the correction is decided from the level it
	 * read — and a key already used for this operation is replayed rather than applied twice. The key
	 * is the resolver's own argument because this mutation has no input object to carry it, which is
	 * the second spelling the platform's retry-safety convention reads.
	 */
	@Mutation('applyStockAdjustment')
	@Permissions(InventoryPermission.STOCK_EDIT as PermissionsEnum)
	@Versioned({ target: STOCK_LEVEL_VERSION_TARGET })
	@Idempotent({ scope: 'stock.adjust', required: false, resourceType: 'stock-adjustment' })
	async applyStockAdjustment(
		@Args('id') id: string,
		@Args('idempotencyKey', { type: () => String, nullable: true }) idempotencyKey: string
	): Promise<any> {
		void idempotencyKey;

		return await this.service.apply(id).then((result) => ({ ...result.adjustment, version: result.version }));
	}

	/**
	 * Cancels a drafted correction, so that it can never be applied.
	 *
	 * The route it mirrors is `POST /stock-adjustments/:id/cancel`, DTO-less on both sides: the handler
	 * takes the identifier and nothing else, and so does this field, because there is nothing else to
	 * state about an instruction that is being withdrawn rather than performed.
	 *
	 * The permission is the route's own — `STOCK_EDIT` — and not the class-level `STOCK_VIEW`: a cancel
	 * is the other end of the apply beside it, and a surface that let a reader of corrections close one
	 * would be a second authorisation rule for one row. The route declares no retry scope and no version
	 * expectation — a cancel is idempotent by the row's own status, which refuses the second one — so the
	 * field declares neither, which is what keeps a keyless GraphQL retry answering as a keyless REST
	 * retry does.
	 *
	 * @param id The adjustment to cancel.
	 * @returns The adjustment, closed without a ledger row.
	 */
	@Mutation('cancelStockAdjustment')
	@Permissions(InventoryPermission.STOCK_EDIT as PermissionsEnum)
	async cancelStockAdjustment(@Args('id') id: string): Promise<any> {
		return await this.service.cancel(id);
	}
}
