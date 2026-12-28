import { ID, PluginScope, PluginSubscriptionStatus, IPagination } from '@gauzy/contracts';
import { parseFindOptionsRelations } from '@gauzy/core';
import { Injectable, Logger } from '@nestjs/common';
import { In, Not } from 'typeorm';
import { IPluginSubscription } from '../../shared';
import { PluginSubscription } from '../entities';
import { MikroOrmPluginSubscriptionRepository, TypeOrmPluginSubscriptionRepository } from '../repositories';
import { RegistryTenantAwareCrudService } from './registry-crud.service';

@Injectable()
export class PluginSubscriptionService extends RegistryTenantAwareCrudService<PluginSubscription> {
	private readonly logger = new Logger(PluginSubscriptionService.name);

	constructor(
		public readonly typeOrmPluginSubscriptionRepository: TypeOrmPluginSubscriptionRepository,
		public readonly mikroOrmPluginSubscriptionRepository: MikroOrmPluginSubscriptionRepository
	) {
		super(typeOrmPluginSubscriptionRepository, mikroOrmPluginSubscriptionRepository);
	}

	/**
	 * Every subscription to a plugin, in every tenant, newest first, with its plan: the publisher's list, past the
	 * tenant scope of every other read here. Only for the plugin's publisher: the caller must have checked that first.
	 *
	 * @param pluginId - The plugin.
	 */
	public async findAllOfPluginInAnyTenant(pluginId: ID): Promise<IPagination<PluginSubscription>> {
		const [items, total] = await this.typeOrmPluginSubscriptionRepository.findAndCount({
			where: { pluginId },
			relations: { plan: true },
			order: { createdAt: 'DESC' }
		});
		return { items, total };
	}

	/**
	 * The users, among those given, who already hold a child subscription of the parent that was not cancelled.
	 *
	 * @param parentSubscriptionId - The ID of the parent subscription
	 * @param userIds - The users to look for
	 * @param tenantId - The tenant ID
	 */
	async findAssignedUserIds(parentSubscriptionId: ID, userIds: ID[], tenantId: ID): Promise<ID[]> {
		const children = await this.find({
			where: {
				parentId: parentSubscriptionId,
				subscriberId: In(userIds),
				status: Not(PluginSubscriptionStatus.CANCELLED),
				tenantId
			}
		});
		return children.map(({ subscriberId }) => subscriberId);
	}

	/**
	 * Create child subscriptions for users
	 * @param parentSubscriptionId - The ID of the parent subscription
	 * @param userIds - Array of user IDs to create subscriptions for
	 * @param tenantId - The tenant ID
	 * @param organizationId - The organization ID (optional)
	 * @returns Promise<PluginSubscription[]> - The created child subscriptions
	 */
	async createChildSubscriptions(
		parentSubscriptionId: ID,
		userIds: ID[],
		tenantId: ID,
		organizationId?: ID
	): Promise<PluginSubscription[]> {
		// Find the parent subscription
		const { success, record: parent } = await this.findOneOrFailByIdString(parentSubscriptionId, {
			relations: ['plugin', 'pluginTenant']
		});

		if (!success || !parent) {
			throw new Error('Parent subscription not found');
		}

		if (!parent.pluginId) {
			throw new Error('Parent subscription pluginId is missing');
		}

		if (!parent.pluginTenantId) {
			throw new Error('Parent subscription pluginTenantId is missing');
		}

		// Find existing child subscriptions in a single query
		const existingChildren = await this.find({
			where: {
				parentId: parentSubscriptionId,
				subscriberId: In(userIds),
				tenantId
			},
			select: ['subscriberId']
		});

		const existingUserIds = new Set(existingChildren.map((child) => child.subscriberId));
		const newUserIds = userIds.filter((userId) => !existingUserIds.has(userId));

		if (newUserIds.length === 0) {
			return [];
		}

		// Create child subscriptions in parallel (create() already persists)
		const createdChildren = await Promise.all(
			newUserIds.map((userId) =>
				this.create({
					pluginId: parent.pluginId,
					pluginTenantId: parent.pluginTenantId,
					planId: parent.planId,
					parentId: parentSubscriptionId,
					subscriberId: userId,
					tenantId,
					organizationId,
					status: parent.status,
					scope: PluginScope.USER,
					startDate: new Date(),
					endDate: parent.endDate,
					autoRenew: false,
					metadata: {
						createdFrom: 'assignment',
						parentSubscriptionId,
						assignedAt: new Date().toISOString()
					}
				})
			)
		);

		this.logger.log(`Created ${createdChildren.length} child subscriptions for parent ${parentSubscriptionId}`);

		return createdChildren;
	}

	/**
	 * Revoke child subscriptions for users
	 * @param parentSubscriptionId - The ID of the parent subscription
	 * @param userIds - Array of user IDs to revoke subscriptions for
	 * @returns Promise<PluginSubscription[]> - The revoked child subscriptions
	 */
	async revokeChildSubscriptions(parentSubscriptionId: ID, userIds: ID[]): Promise<PluginSubscription[]> {
		const revokedSubscriptions: PluginSubscription[] = [];

		for (const userId of userIds) {
			// Find child subscription
			const {record: childSubscription, success} = await this.findOneOrFailByWhereOptions({
				parentId: parentSubscriptionId,
				subscriberId: userId,
				status: In([PluginSubscriptionStatus.ACTIVE, PluginSubscriptionStatus.PENDING])
			});

			if (success) {
				// Update status to cancelled/revoked
				const updated = await this.update(childSubscription.id, {
					status: PluginSubscriptionStatus.CANCELLED,
					cancelledAt: new Date(),
					cancellationReason: 'Access revoked by administrator'
				});

				if (updated) {
					// Fetch the updated subscription and manually update metadata
					const {record: updatedSubscription, success} = await this.findOneOrFailByIdString(childSubscription.id);
					if (success) {
						// Update metadata separately if needed
						updatedSubscription.metadata = {
							...updatedSubscription.metadata,
							revokedAt: new Date().toISOString(),
							revokedBy: 'administrator'
						};
						// Save the metadata changes
						await this.save(updatedSubscription);
						revokedSubscriptions.push(updatedSubscription);
					}
				}
			}
		}

		return revokedSubscriptions;
	}

	/**
	 * A subscription by id in whichever tenant holds it, past the tenant scope of every other read here. Only for the
	 * publisher of its plugin, who sells to every tenant: the caller must have checked that first.
	 *
	 * @param id - The subscription.
	 * @param relations - The relations to load with it.
	 * @returns The subscription, or `null` when there is none.
	 */
	public findOneInAnyTenant(id: ID, relations: string[] = []): Promise<PluginSubscription | null> {
		return this.typeOrmPluginSubscriptionRepository.findOne({
			where: { id },
			relations: parseFindOptionsRelations<PluginSubscription>(relations)
		});
	}

	/**
	 * Writes to a subscription in whichever tenant holds it. Only for the publisher of its plugin, as
	 * {@link findOneInAnyTenant}; its tenant, organization and subscriber stay as stored.
	 *
	 * @param id - The subscription.
	 * @param changes - The fields to write.
	 */
	public async updateInAnyTenant(id: ID, changes: Partial<IPluginSubscription>): Promise<void> {
		await this.typeOrmPluginSubscriptionRepository.update({ id }, changes as Partial<PluginSubscription>);
	}

	/**
	 * Saves a subscription read with {@link findOneInAnyTenant}, in its own tenant rather than the caller's.
	 *
	 * @param subscription - The subscription, as read and changed.
	 */
	public saveInAnyTenant(subscription: PluginSubscription): Promise<PluginSubscription> {
		return this.saveWithoutEnrichment(subscription);
	}

	public upsert(entity: IPluginSubscription): Promise<IPluginSubscription> {
		return this.upsert(entity);
	}
}
