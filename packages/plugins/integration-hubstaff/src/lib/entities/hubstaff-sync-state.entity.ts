import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { JoinColumn, RelationId, Repository } from 'typeorm';
import {
	HubstaffAuthorizationState,
	HubstaffSyncMode,
	HUBSTAFF_SYNC_OPTION_LIMITS,
	ID,
	IHubstaffSyncState,
	IIntegrationTenant
} from '@gauzy/contracts';
import {
	ColumnIndex,
	IntegrationTenant,
	MikroOrmBaseEntityRepository,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';

/**
 * The sync state of one Hubstaff connection: the options a person chose for its runs, how far the last run that
 * succeeded read, and whether Hubstaff still accepts its authorization. One row per connection, written on the first
 * change; a connection without one reads the defaults. It holds no credential. Disconnecting (the integration tenant
 * goes) takes it with it.
 */
@MultiORMEntity('hubstaff_sync_state', { mikroOrmRepository: () => MikroOrmHubstaffSyncStateRepository })
export class HubstaffSyncState extends TenantOrganizationBaseEntity implements IHubstaffSyncState {
	/** The connection (`integration_tenant`). */
	@MultiORMManyToOne(() => IntegrationTenant, { onDelete: 'CASCADE' })
	@JoinColumn()
	integration?: IIntegrationTenant;

	@RelationId((state: HubstaffSyncState) => state.integration)
	@ColumnIndex('UQ_hubstaff_sync_state_integration', { unique: true })
	@MultiORMColumn({ relationId: true })
	integrationId!: ID;

	@MultiORMColumn({ type: 'varchar', length: 16, default: HubstaffSyncMode.RANGE })
	syncMode!: HubstaffSyncMode;

	@MultiORMColumn({ type: 'integer', default: HUBSTAFF_SYNC_OPTION_LIMITS.updateMarginHours.default })
	updateMarginHours!: number;

	@MultiORMColumn({ type: 'integer', default: HUBSTAFF_SYNC_OPTION_LIMITS.fullRunEveryDays.default })
	fullRunEveryDays!: number;

	@MultiORMColumn({ type: 'boolean', default: false })
	linkClientsByName!: boolean;

	@MultiORMColumn({ type: Date, nullable: true })
	linkClientsConfirmedAt?: Date | null;

	@MultiORMColumn({ type: Date, nullable: true })
	timeWatermark?: Date | null;

	@MultiORMColumn({ type: Date, nullable: true })
	lastFullRunAt?: Date | null;

	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	hubstaffOrganizationId?: string | null;

	@MultiORMColumn({ type: 'varchar', length: 36, nullable: true })
	lastRunId?: ID | null;

	@MultiORMColumn({ type: 'varchar', length: 16, default: HubstaffAuthorizationState.OK })
	authorizationState!: HubstaffAuthorizationState;

	@MultiORMColumn({ type: Date, nullable: true })
	tokenExpiresAt?: Date | null;
}

@Injectable()
export class MikroOrmHubstaffSyncStateRepository extends MikroOrmBaseEntityRepository<HubstaffSyncState> {}

@Injectable()
export class TypeOrmHubstaffSyncStateRepository extends Repository<HubstaffSyncState> {
	constructor(@InjectRepository(HubstaffSyncState) readonly repository: Repository<HubstaffSyncState>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
