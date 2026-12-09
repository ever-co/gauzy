import { Injectable } from '@nestjs/common';
import { DiscoveryService, Reflector } from '@nestjs/core';
import { BaseEntityEnum } from '@gauzy/contracts';
import { IPollHost, IPollHostAccessPolicy, PollHostAccessPolicy } from './poll-host-access.policy';
import { PollHostAccessRegistry } from './poll-host-access.registry';

@PollHostAccessPolicy()
@Injectable()
class CommentPollHostPolicy implements IPollHostAccessPolicy {
	readonly entity = BaseEntityEnum.Comment;
	async findHost(): Promise<IPollHost | null> {
		return null;
	}
}

@PollHostAccessPolicy()
@Injectable()
class OtherCommentPollHostPolicy implements IPollHostAccessPolicy {
	readonly entity = BaseEntityEnum.Comment;
	async findHost(): Promise<IPollHost | null> {
		return null;
	}
}

@Injectable()
class UndecoratedBroadcastPolicy implements IPollHostAccessPolicy {
	readonly entity = BaseEntityEnum.Broadcast;
	async findHost(): Promise<IPollHost | null> {
		return null;
	}
}

function discoveryOf(instances: object[]): DiscoveryService {
	const providers = instances.map((instance) => ({ instance, metatype: instance.constructor }));
	return { getProviders: () => providers } as unknown as DiscoveryService;
}

describe('PollHostAccessRegistry', () => {
	it('discovers the providers marked as poll host policies, and no other', () => {
		const registry = new PollHostAccessRegistry(
			discoveryOf([new CommentPollHostPolicy(), new UndecoratedBroadcastPolicy()]),
			new Reflector()
		);

		registry.onModuleInit();

		expect(registry.hostTypes()).toEqual([BaseEntityEnum.Comment]);
		expect(registry.policyFor(BaseEntityEnum.Comment)).toBeInstanceOf(CommentPollHostPolicy);
		expect(registry.policyFor(BaseEntityEnum.Broadcast)).toBeUndefined();
		expect(registry.policyFor(undefined)).toBeUndefined();
	});

	it('keeps one rule per record type: a second class fails, a second instance of the same class is the same rule', () => {
		const registry = new PollHostAccessRegistry();
		const first = new CommentPollHostPolicy();

		registry.register(first);
		registry.register(new CommentPollHostPolicy());

		expect(registry.policyFor(BaseEntityEnum.Comment)).toBe(first);
		expect(() => registry.register(new OtherCommentPollHostPolicy())).toThrow(
			'A poll host policy for "Comment" is already registered.'
		);
	});

	it('registers nothing without discovery, so no record type carries polls', () => {
		const registry = new PollHostAccessRegistry();

		registry.onModuleInit();

		expect(registry.hostTypes()).toEqual([]);
	});
});
