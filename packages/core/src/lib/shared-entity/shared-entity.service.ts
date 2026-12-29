import {
    BadRequestException,
    ForbiddenException,
    HttpException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
    Optional
} from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource, DeleteResult, FindOneOptions, FindOptionsWhere, IsNull, Repository, SaveOptions, UpdateResult } from "typeorm";

import { BaseEntityEnum, ID, IShareRule, PermissionsEnum } from "@gauzy/contracts";
import { RequestContext } from "../core/context";
import { TenantAwareCrudService } from "../core/crud";
import { hashRandomToken } from "../core/util/hashed-token";
import { MikroOrmSharedEntityRepository } from "./repository/mikro-orm-shared-entity.repository";
import { TypeOrmSharedEntityRepository } from "./repository/type-orm-shared-entity.repository";
import { RecordReadRoutes } from "./record-read-routes";
import { SharedEntity } from "./shared-entity.entity";
import {
    assertShareFieldsArePublishable,
    assertShareRulesAreSafe,
    buildSharedEntityRelations,
    buildSharedEntitySelect,
    filterSharedEntity,
    generateSharedEntityToken
} from "./shared-entity.helper";
import { assertCallerMayShare, isWithinShareRules } from "./shared-entity.access";
import {
    asksForCode,
    hashedLinkToken,
    isHashedLinkToken,
    isLinkOpen,
    ISharedEntityLinkCreateInput,
    ISharedEntityLinkOptions,
    ISharedEntityLinkPolicy,
    ISharedEntityLinkScope,
    ISharedEntityLinkToken,
    ISharedEntityLinkVisit,
    linkOptionsOf,
    plainLinkToken,
    SHARED_ENTITY_LINK_MISS,
    SHARED_ENTITY_LINK_POLICY,
    withoutLinkColumns
} from "./shared-entity.links";
import { ManagedEmployeeService } from "../employee/managed-employee.service";

const logger = new Logger('SharedEntityService');

@Injectable()
export class SharedEntityService extends TenantAwareCrudService<SharedEntity> {
    constructor(
        @InjectDataSource() private readonly dataSource: DataSource,
        typeOrmSharedEntityRepository: TypeOrmSharedEntityRepository,
        mikroOrmSharedEntityRepository: MikroOrmSharedEntityRepository,
        private readonly managedEmployeeService: ManagedEmployeeService,
        @Optional() @Inject(SHARED_ENTITY_LINK_POLICY) private readonly linkPolicy?: ISharedEntityLinkPolicy,
        @Optional() private readonly readRoutes?: RecordReadRoutes
    ) {
        super(typeOrmSharedEntityRepository, mikroOrmSharedEntityRepository);
    }

    /**
     * Creates a new shared entity.
     *
     * @param input - The input data for creating a shared entity.
     * @returns A promise that resolves to the created shared entity.
     * @throws {BadRequestException} If an error occurs during the creation of the shared entity.
     */
    async create(input: ISharedEntityLinkCreateInput): Promise<SharedEntity> {
        try {
            // Extract the tenant/organization IDs from the request context, falling back to the input
            const tenantId = RequestContext.currentTenantId() || input.tenantId;
            const organizationId = RequestContext.currentOrganizationId() || input.organizationId;

            // Security: only allow sharing a record that belongs to the caller's tenant (and
            // organization, for org-scoped entities). Without this check a user could create a
            // share-link pointing at another tenant's record by its id (cross-tenant IDOR -
            // GHSA-gpg5-qwjc-8hqh / GHSA-cx2q-xmh2-pc38).
            const targetRepository = this.resolveRepository(input.entity);
            const shareRules = this.parseShareRules(input.shareRules);
            // Only real, tenant-scoped relations, to a bounded depth (see assertShareRulesAreSafe).
            assertShareRulesAreSafe(targetRepository.metadata, shareRules);
            assertShareFieldsArePublishable(targetRepository.metadata, shareRules);
            const owned = await targetRepository.findOne({
                where: this.buildScopedWhere(targetRepository, input.entityId, tenantId, organizationId)
            });
            if (!owned) {
                throw new ForbiddenException('Cannot share an entity that does not belong to your tenant');
            }
            // The link is read without signing in, so the caller must be allowed to read what it shares.
            await assertCallerMayShare(
                targetRepository.metadata,
                owned,
                shareRules,
                this.dataSource,
                this.managedEmployeeService,
                this.readRoutes
            );

            const linkOptions = linkOptionsOf(input, new Date());
            this.assertCodeCanBeChecked(linkOptions);

            // Generate a unique token for the shared entity
            const linkToken = await this.newLinkToken({
                tenantId,
                organizationId,
                entity: input.entity,
                entityId: input.entityId
            });

            // Create and return the shared entity. Persist the SAME tenant/organization that the
            // ownership check above was scoped to, so the token-resolution path (which trusts the
            // stored scope) cannot be widened by a caller-supplied organizationId.
            return await super.create({
                ...withoutLinkColumns(input),
                ...linkToken,
                ...linkOptions,
                tenantId,
                organizationId
            });
        } catch (error) {
            // Preserve intentional HTTP exceptions (e.g. the ownership ForbiddenException above)
            if (error instanceof HttpException) {
                throw error;
            }
            throw new BadRequestException(`Failed to create shared entity: ${error?.message || error}`);
        }
    }

    /**
     * Gets a shared entity by token.
     *
     * @param token - The token of the shared entity.
     * @param code - The code the visitor gave, for a link that asks for one.
     * @returns The shared entity.
     * @throws {NotFoundException} If the shared entity is not found, or its link does not open.
     */
    async getSharedEntityByToken(token: string, code?: string): Promise<any>  {
        try {
            // Get the shared entity by token, if its link opens
            const sharedEntity = await this.findOpenLink(token, code);

            if (!sharedEntity) {
                throw new NotFoundException('Shared entity not found');
            }

            const shareRules = this.parseShareRules(sharedEntity.shareRules);

            // Get the repository for the shared entity
            const repository = this.resolveRepository(sharedEntity.entity);
            // Re-validated at resolution time too: rules stored before this guard existed (or edited
            // through another path) must not be able to traverse out of the tenant.
            assertShareRulesAreSafe(repository.metadata, shareRules);

            // Construct the find options for the shared entity.
            // Scope the lookup to the share's OWN tenant/organization so a token issued by tenant A can
            // never resolve a record belonging to tenant B (the route is @Public(), so there is no
            // request-context tenant to rely on) - GHSA-gpg5-qwjc-8hqh / GHSA-cx2q-xmh2-pc38.
            const findOptions = this.buildFindOptions(
                repository,
                sharedEntity.entityId,
                sharedEntity.tenantId,
                sharedEntity.organizationId,
                shareRules
            );

            // Get the entity
            const entity = await repository.findOne(findOptions);

            if (!entity) {
                throw new NotFoundException('Entity not found');
            }

            // Return the entity, dropping any joined row outside the share's own scope. The target
            // metadata is passed so each hop knows whether a `tenantId` is REQUIRED (fail closed).
            const shared = filterSharedEntity(
                entity,
                shareRules,
                {
                    tenantId: sharedEntity.tenantId,
                    organizationId: sharedEntity.organizationId
                },
                repository.metadata
            );
            await this.countView(sharedEntity);
            return shared;
        } catch (error) {
            throw new NotFoundException(`Failed to get shared entity by token: ${error?.message || error}`);
        }
    }

    /**
     * The share whose link the token opens.
     *
     * A token of a link created while the access feature is on is looked up by its hash only; any other value is
     * looked up as the token itself, among the links that have no hash, as every link was before. A revoked link,
     * one past its expiry and one whose code the visitor did not give answer as a token that was never issued.
     */
    private async findOpenLink(token: string, code: string | undefined): Promise<SharedEntity> {
        const link = await this.findLinkByToken(token);
        const isOpen = isLinkOpen(link, new Date());
        if (!isOpen) {
            throw new NotFoundException(SHARED_ENTITY_LINK_MISS);
        }
        const codeAccepted = await this.isCodeAccepted(link, code);
        if (!codeAccepted) {
            throw new NotFoundException(SHARED_ENTITY_LINK_MISS);
        }
        return link;
    }

    private async findLinkByToken(token: string): Promise<SharedEntity> {
        if (isHashedLinkToken(token)) {
            const tokenHash = hashRandomToken(token);
            return await this.findOneByOptions({ where: { tokenHash } });
        }
        return await this.findOneByOptions({ where: { token, tokenHash: IsNull() } });
    }

    /** Whether the visitor may open the link: always for a link without a code, else as the bound policy says. */
    private async isCodeAccepted(link: SharedEntity, code: string | undefined): Promise<boolean> {
        if (!asksForCode(link)) {
            return true;
        }
        if (!this.linkPolicy?.acceptsCode) {
            return false;
        }
        const visit = {
            id: link.id,
            tenantId: link.tenantId,
            organizationId: link.organizationId,
            entity: link.entity,
            entityId: link.entityId
        };
        return await this.policyAcceptsCode(visit, code);
    }

    /**
     * The bound policy's answer on a code. A check that fails counts as a wrong code: the visitor gets the answer of a
     * token that was never issued. The log names the share only: the policy's error text may carry the code.
     */
    private async policyAcceptsCode(visit: ISharedEntityLinkVisit, code: string | undefined): Promise<boolean> {
        try {
            const accepted = await this.linkPolicy.acceptsCode(visit, code);
            return accepted === true;
        } catch {
            logger.warn(`The code of shared entity ${visit.id} could not be checked.`);
            return false;
        }
    }

    /**
     * Counts one opening of a link. A count that cannot be written does not keep the visitor from the record.
     */
    private async countView(link: SharedEntity): Promise<void> {
        try {
            await this.recordView(link.id, new Date());
        } catch (error) {
            logger.warn(`The view of shared entity ${link.id} was not counted: ${error?.message || error}`);
        }
    }

    /**
     * Writes the count and the time of the last view, and nothing else: the visitor is a stranger, so the row's
     * `updatedAt` is kept and no listener stamps the row with whoever is signed in.
     */
    private async recordView(id: ID, viewedAt: Date): Promise<void> {
        const viewCount = this.dataSource.driver.escape('viewCount');
        const lastViewedAt = this.dataSource.driver.escape('lastViewedAt');
        const updatedAt = this.dataSource.driver.escape('updatedAt');
        // Two views can write in the other order than they happened: both are counted, and the later time is kept.
        const latestViewedAt = `CASE WHEN ${lastViewedAt} IS NULL OR ${lastViewedAt} < :viewedAt THEN :viewedAt ELSE ${lastViewedAt} END`;
        const storedViewedAt = this.storedValueOf('lastViewedAt', viewedAt);
        await this.dataSource
            .createQueryBuilder()
            .update(SharedEntity)
            .set({
                viewCount: () => `COALESCE(${viewCount}, 0) + 1`,
                lastViewedAt: () => latestViewedAt,
                updatedAt: () => updatedAt
            })
            .setParameter('viewedAt', storedViewedAt)
            .where({ id })
            .callListeners(false)
            .updateEntity(false)
            .execute();
    }

    /** A value as the driver writes it into the column, so that it compares with what is stored (text on SQLite). */
    private storedValueOf(property: string, value: Date): unknown {
        const column = this.dataSource.getMetadata(SharedEntity).findColumnWithPropertyName(property);
        return this.dataSource.driver.preparePersistentValue(value, column);
    }

    /**
     * The token columns of a new link: a hashed token beside the kept token while the access feature is on for the
     * link's tenant, else a token as every link had before.
     */
    private async newLinkToken(scope: ISharedEntityLinkScope): Promise<ISharedEntityLinkToken> {
        const hashes = await this.hashesNewLinks(scope);
        if (hashes) {
            return hashedLinkToken();
        }
        return plainLinkToken(generateSharedEntityToken());
    }

    private async hashesNewLinks(scope: ISharedEntityLinkScope): Promise<boolean> {
        if (!this.linkPolicy?.hashesNewLinks) {
            return false;
        }
        const hashes = await this.linkPolicy.hashesNewLinks(scope);
        return hashes === true;
    }

    /**
     * Refuses a link that asks for a code where nothing can check one: it would never open.
     *
     * @throws BadRequestException when no bound policy checks codes.
     */
    private assertCodeCanBeChecked(options: ISharedEntityLinkOptions): void {
        if (!options.requireCode) {
            return;
        }
        if (this.linkPolicy?.acceptsCode) {
            return;
        }
        throw new BadRequestException(
            'This link cannot ask for a code: no code check is available here. Create it without a code.'
        );
    }

    /**
     * Revokes a link, if the caller manages it ({@link callerManages}): from then on its token answers as a token that
     * was never issued. The share itself is kept, so its author still sees it. Revoking it again changes nothing.
     *
     * @param id - The share's id.
     * @returns The share, without its token unless the caller manages it.
     */
    public async revoke(id: ID): Promise<SharedEntity> {
        await this.assertCallerManages(id);
        const share = await this.findOneByIdString(id);
        const isRevoked = Boolean(share?.revokedAt);
        if (!isRevoked) {
            await this.revokeIfLive(id);
        }
        const revoked = await this.findOneByIdString(id);
        return this.withTokenForManager(revoked);
    }

    /**
     * Writes the revocation only on a row that is not revoked yet, so a revocation that commits in between keeps its own
     * time. The base update reads the row by the same condition first: finding none means it was revoked meanwhile.
     */
    private async revokeIfLive(id: ID): Promise<void> {
        const stillLive = { id, revokedAt: IsNull() } as FindOptionsWhere<SharedEntity>;
        try {
            await super.update(stillLive, { revokedAt: new Date() });
        } catch (error) {
            if (error instanceof NotFoundException) {
                return;
            }
            throw error;
        }
    }

    /**
     * Builds the find options for the shared entity.
     *
     * @param repository - The repository for the target entity (used to detect tenant/org columns).
     * @param entityId - The ID of the entity.
     * @param tenantId - The tenant ID the shared entity belongs to (used to enforce tenant isolation).
     * @param organizationId - The organization ID the shared entity belongs to (org-scoped isolation).
     * @param rules - The share rules for the shared entity.
     * @returns The find options for the shared entity.
     */
    private buildFindOptions(
        repository: Repository<any>,
        entityId: ID,
        tenantId: ID,
        organizationId: ID,
        rules: IShareRule
    ): FindOneOptions<any> {
        return {
            where: this.buildScopedWhere(repository, entityId, tenantId, organizationId),
            select: buildSharedEntitySelect(rules, repository.metadata),
            relations: buildSharedEntityRelations(rules)
        }
    }

    /**
     * Builds a tenant- (and organization-) scoped `where` clause for a target entity.
     *
     * The `tenantId`/`organizationId` predicates are only added when the target entity actually has
     * those columns. Some shareable entity types (e.g. Tenant, Language, Currency) are global and have
     * no `tenantId` column; adding it unconditionally would either error or silently degrade the lookup
     * to `id`-only (no isolation).
     *
     * @param repository - The repository for the target entity.
     * @param entityId - The ID of the entity.
     * @param tenantId - The caller's/share's tenant ID.
     * @param organizationId - The caller's/share's organization ID.
     * @returns A `where` object scoped by the columns the entity actually has.
     */
    private buildScopedWhere(
        repository: Repository<any>,
        entityId: ID,
        tenantId?: ID,
        organizationId?: ID
    ): Record<string, any> {
        const where: Record<string, any> = { id: entityId };
        const hasTenantColumn = !!repository.metadata.findColumnWithPropertyName('tenantId');
        // Global (tenant-less) entity types — Tenant, Language, Currency, ... — are NOT shareable:
        // there is no tenant column to scope them by, so the lookup would be id-only and their inverse
        // relations reach into every tenant (GHSA-gpg5-qwjc-8hqh / GHSA-cx2q-xmh2-pc38).
        if (!hasTenantColumn) {
            throw new ForbiddenException(`Entity "${repository.metadata.name}" is not tenant-scoped and cannot be shared`);
        }
        // Fail closed: a tenant-scoped entity without a tenant to scope by must not fall back to an
        // `id`-only lookup on the public token route.
        if (!tenantId) {
            throw new ForbiddenException('Cannot resolve a tenant-scoped entity without a tenant context');
        }
        where['tenantId'] = tenantId;
        if (organizationId && repository.metadata.findColumnWithPropertyName('organizationId')) {
            where['organizationId'] = organizationId;
        }
        return where;
    }

    /**
     * Updates a share. The target (entity/entityId) and the token are pinned at creation and never
     * client-editable; when the rules change they are re-validated against the target's metadata.
     *
     * @param id - The shared entity id.
     * @param input - The update payload.
     * @returns The updated shared entity.
     */
    public async update(
        id: ID | number | FindOptionsWhere<SharedEntity>,
        input: Partial<SharedEntity>
    ): Promise<SharedEntity | UpdateResult> {
        await this.assertCallerManages(id);
        const {
            id: _id,
            entity: _entity,
            entityId: _entityId,
            token: _token,
            tenant: _tenant,
            tenantId: _tenantId,
            organization: _organization,
            organizationId: _organizationId,
            ...editable
        } = (input ?? {}) as any;
        // The link's state changes through its own routes (revocation) or not at all (the hash, the count).
        const safeInput = withoutLinkColumns(editable);
        if (safeInput.shareRules !== undefined) {
            // The inherited signature accepts an object criterion too; resolving it through
            // `findOneByIdString` would build `{ id: <object> }` and silently match nothing, so the
            // rules would go unvalidated. Branch on the criterion type instead.
            const existing =
                typeof id === 'object' && id !== null
                    ? await this.findOneByWhereOptions(id)
                    : await this.findOneByIdString(id as ID);
            if (!existing) {
                throw new NotFoundException('Shared entity not found');
            }
            const targetRepository = this.resolveRepository(existing.entity);
            const shareRules = this.parseShareRules(safeInput.shareRules);
            assertShareRulesAreSafe(targetRepository.metadata, shareRules);
            assertShareFieldsArePublishable(targetRepository.metadata, shareRules);
            // Only an edit that widens the share is checked like a new one: REST and GraphQL both
            // require the rules on every edit, so a sharedOptions edit resends them unchanged.
            if (!isWithinShareRules(shareRules, existing.shareRules)) {
                const target = await targetRepository.findOne({
                    where: this.buildScopedWhere(
                        targetRepository,
                        existing.entityId,
                        existing.tenantId,
                        existing.organizationId
                    )
                });
                await assertCallerMayShare(
                    targetRepository.metadata,
                    target,
                    shareRules,
                    this.dataSource,
                    this.managedEmployeeService,
                    this.readRoutes
                );
            }
        }
        return await super.update(id as any, safeInput);
    }

    /**
     * shareRules is stored as JSON(B) on Postgres/MySQL and as text on SQLite; normalise to an object.
     *
     * @param shareRules - The stored or submitted rules.
     */
    private parseShareRules(shareRules: IShareRule | string): IShareRule {
        if (typeof shareRules === 'string') {
            try {
                return JSON.parse(shareRules) as IShareRule;
            } catch {
                throw new BadRequestException('shareRules must be valid JSON');
            }
        }
        return shareRules as IShareRule;
    }

    /**
     * Resolves the repository for the given entity name.
     *
     * @param entityName - The name of the entity.
     * @returns The repository for the given entity name.
     * @throws {BadRequestException} If the repository for the given entity name is not found.
     */
    private resolveRepository(entityName: BaseEntityEnum): Repository<any> {
        const repository = this.dataSource.getRepository(entityName);
        if (!repository) {
            throw new BadRequestException(`Repository for entity "${entityName}" not found`);
        }
        return repository;
    }

    /**
     * Whether the caller manages a share: its author, or an organization administrator (`ALL_ORG_EDIT`).
     *
     * A share's token reads its record without signing in, so whoever holds the token holds the share. Every
     * member of the tenant reaches the share routes (they state no permission), and a member who could list
     * another member's tokens could read the invoice, payment or candidate it names without the permission
     * that record needs; one who could edit or withdraw another member's share could widen or revoke a link
     * they did not issue.
     *
     * @param share - The share, as stored.
     * @returns Whether the caller may see its token and change or withdraw it.
     */
    public callerManages(share: Pick<SharedEntity, "createdByUserId">): boolean {
        const userId = RequestContext.currentUserId();
        return (
            (!!userId && share?.createdByUserId === userId) ||
            RequestContext.hasPermission(PermissionsEnum.ALL_ORG_EDIT)
        );
    }

    /**
     * The share as the caller may read it: without its token unless they manage it ({@link callerManages}).
     *
     * @param share - The share, as stored.
     * @returns The share, or a copy of it without its token.
     */
    public withTokenForManager(share: SharedEntity): SharedEntity {
        if (!share || this.callerManages(share)) {
            return share;
        }
        // A plain copy loses the entity's serialization rules, so the hashes are dropped here as well
        const {
            token: _token,
            tokenHash: _tokenHash,
            tokenEncrypted: _tokenEncrypted,
            recipientEmailHash: _recipientEmailHash,
            ...withoutToken
        } = share;
        void _token;
        void _tokenHash;
        void _tokenEncrypted;
        void _recipientEmailHash;
        return withoutToken as SharedEntity;
    }

    /**
     * Removes a share outright, if the caller manages it ({@link callerManages}).
     */
    public async delete(
        criteria: string | FindOptionsWhere<SharedEntity>,
        options?: FindOneOptions<SharedEntity>
    ): Promise<DeleteResult> {
        await this.assertCallerManages(criteria);
        return await super.delete(criteria, options as any);
    }

    /**
     * Withdraws a share, if the caller manages it ({@link callerManages}).
     */
    public async softRemove(id: ID, options?: any, saveOptions?: SaveOptions): Promise<SharedEntity> {
        await this.assertCallerManages(id);
        return await super.softRemove(id, options, saveOptions);
    }

    /**
     * Restores a withdrawn share, if the caller manages it ({@link callerManages}).
     */
    public async softRecover(id: ID, options?: any, saveOptions?: SaveOptions): Promise<SharedEntity> {
        await this.assertCallerManages(id, true);
        return await super.softRecover(id, options, saveOptions);
    }

    /**
     * Refuses a change to a share the caller does not manage ({@link callerManages}). The lookup is the
     * tenant-scoped one, so a share of another tenant is still a miss rather than a refusal.
     *
     * @param criteria - The share's id, or the criterion an update or a removal was given.
     * @param withDeleted - Whether a withdrawn share counts (the recovery acts on one).
     * @throws ForbiddenException when the caller is neither the author nor an organization administrator.
     */
    private async assertCallerManages(
        criteria: ID | number | FindOptionsWhere<SharedEntity>,
        withDeleted = false
    ): Promise<void> {
        const lookup = (withDeleted ? { withDeleted: true } : undefined) as any;
        const shares =
            typeof criteria === "object" && criteria !== null
                ? await this.find({ where: criteria, withDeleted } as any)
                : [await this.findOneByIdString(String(criteria), lookup)];
        if (shares.some((share) => !this.callerManages(share))) {
            throw new ForbiddenException(
                "Only the author of a share, or an organization administrator, may change or withdraw it"
            );
        }
    }
}
