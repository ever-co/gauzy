import { Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { DiscoveryService, Reflector } from '@nestjs/core';
import { POLL_HOST_ACCESS_POLICY, IPollHostAccessPolicy } from './poll-host-access.policy';

/**
 * The poll host policies, one per record type. They are discovered at boot among all providers carrying
 * `@PollHostAccessPolicy()`, the way the comment parent policies are; {@link register} adds one directly (tests, or a
 * provider built by a factory).
 */
@Injectable()
export class PollHostAccessRegistry implements OnModuleInit {
	private readonly policies = new Map<string, IPollHostAccessPolicy>();

	constructor(
		@Optional() private readonly discoveryService?: DiscoveryService,
		@Optional() private readonly reflector?: Reflector
	) {}

	onModuleInit(): void {
		if (!this.discoveryService || !this.reflector) {
			return;
		}
		for (const { instance, metatype } of this.discoveryService.getProviders()) {
			if (this.isPolicyProvider(instance, metatype)) {
				this.register(instance as IPollHostAccessPolicy);
			}
		}
	}

	/**
	 * Adds a policy. A second policy class for the same record type is a wiring mistake and fails boot rather than
	 * replacing the first; another instance of the same class (a provider listed by two modules) is the same rule.
	 */
	register(policy: IPollHostAccessPolicy): void {
		const existing = this.policies.get(policy.entity);
		if (!existing) {
			this.policies.set(policy.entity, policy);
			return;
		}
		if (existing.constructor !== policy.constructor) {
			throw new Error(`A poll host policy for "${policy.entity}" is already registered.`);
		}
	}

	/** The policy of the record type, spelled as its policy spells it; `undefined` when the type carries no polls. */
	policyFor(entity: unknown): IPollHostAccessPolicy | undefined {
		if (typeof entity !== 'string') {
			return undefined;
		}
		return this.policies.get(entity);
	}

	/** The record types that carry polls. */
	hostTypes(): string[] {
		return [...this.policies.keys()];
	}

	private isPolicyProvider(instance: unknown, metatype: unknown): boolean {
		const isClass = typeof metatype === 'function';
		if (!instance || !isClass) {
			return false;
		}
		return Boolean(this.reflector?.get(POLL_HOST_ACCESS_POLICY, metatype as () => void));
	}
}
