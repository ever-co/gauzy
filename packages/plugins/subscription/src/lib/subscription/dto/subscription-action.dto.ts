import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
	ArrayMaxSize,
	IsArray,
	IsBoolean,
	IsDate,
	IsEnum,
	IsNotEmpty,
	IsOptional,
	IsString,
	IsUUID,
	MaxLength
} from 'class-validator';
import { ID } from '@gauzy/contracts';
import { SUBSCRIPTION_BILLING_RUN_MAX_NAMED } from '../../billing-run/subscription-billing-run.rules';
import { toSentInstant } from '../../subscription.instant';

/**
 * A pause: for how long, and why.
 *
 * `until` may be omitted, which means the pause is indefinite and only a resume ends it. The billing
 * run skips a paused subscription either way, and the period is not consumed while it is paused.
 */
export class PauseSubscriptionDTO {
	@ApiPropertyOptional({ type: () => 'timestamptz', description: 'When the subscription resumes itself.' })
	@IsOptional()
	@Transform(toSentInstant)
	@IsDate()
	readonly until?: Date;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	readonly reason?: string;
}

/**
 * A cancellation.
 *
 * `immediate` decides which of the two cancellations this is: the default ends the subscription with
 * the period the customer already paid for, and `true` stops it now.
 */
export class CancelSubscriptionDTO {
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	readonly reason?: string;

	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	readonly immediate?: boolean;
}

/**
 * An expiry, which is what reaching the plan's cycle ceiling or an end date produces.
 */
export class ExpireSubscriptionDTO {
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	readonly reason?: string;
}

/**
 * A move to another plan, and when it takes effect.
 *
 * `IMMEDIATE` settles the difference for the remainder of the current period; `NEXT_PERIOD` schedules
 * the change so the new price applies from the next cycle and no money moves now.
 */
export class ChangeSubscriptionPlanDTO {
	@ApiProperty({ type: () => String })
	@IsNotEmpty()
	@IsUUID()
	readonly planId: ID;

	@ApiPropertyOptional({ type: () => String, description: 'Exact decimal string, e.g. "3.000000".' })
	@IsOptional()
	@IsString()
	readonly quantity?: string;

	@ApiPropertyOptional({ type: () => String, enum: ['IMMEDIATE', 'NEXT_PERIOD'], default: 'IMMEDIATE' })
	@IsOptional()
	@IsEnum(['IMMEDIATE', 'NEXT_PERIOD'])
	readonly effective?: 'IMMEDIATE' | 'NEXT_PERIOD';

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	readonly note?: string;
}

/**
 * A manual billing attempt on one subscription.
 */
export class BillSubscriptionDTO {
	@ApiPropertyOptional({ type: () => 'timestamptz', description: 'Instant to bill against; defaults to now.' })
	@IsOptional()
	// `@Type` is what makes the member sendable at all. A JSON body carries a string, and `@IsDate()`
	// alone refuses it — "asOf must be a Date instance" — so without the conversion the route could only
	// ever be called without an instant, and the operator's "bill this subscription as of the first of
	// the month" was unreachable from every client.
	@Type(() => Date)
	@IsDate()
	readonly asOf?: Date;
}

/**
 * A billing run, narrowed to one subscription or run across every due one.
 *
 * With only `asOf`, `limit` and `subscriptionId`, the route runs the pass it has always run and answers as it always
 * has. A list of subscriptions, a plan, a customer or `async` records the run as a core `SUBSCRIPTION_BILLING_RUN`
 * operation instead, one live run per organization; `preview` answers what that run would do, writing nothing.
 */
export class RunSubscriptionBillingDTO {
	@ApiPropertyOptional({ type: () => String, description: 'Bill only this subscription.' })
	@IsOptional()
	@IsUUID()
	readonly subscriptionId?: ID;

	@ApiPropertyOptional({ type: () => Number, default: 200 })
	@IsOptional()
	readonly limit?: number;

	@ApiPropertyOptional({ type: () => 'timestamptz', description: 'Instant to treat as now.' })
	@IsOptional()
	@Type(() => Date)
	@IsDate()
	readonly asOf?: Date;

	@ApiPropertyOptional({
		type: () => [String],
		maxItems: SUBSCRIPTION_BILLING_RUN_MAX_NAMED,
		description:
			'Bill exactly these subscriptions, for example the ones a preview listed, and none that fell due since. An empty list is read as no list.'
	})
	@IsOptional()
	@IsArray()
	// An empty list is taken as no list: before the member was declared the body dropped it, so `[]` ran the pass the
	// route has always run, and it still does.
	@ArrayMaxSize(SUBSCRIPTION_BILLING_RUN_MAX_NAMED)
	@IsUUID('all', { each: true })
	readonly subscriptionIds?: ID[];

	@ApiPropertyOptional({ type: () => String, description: 'Bill only subscriptions on this plan.' })
	@IsOptional()
	@IsUUID()
	readonly planId?: ID;

	@ApiPropertyOptional({ type: () => String, description: 'Bill only subscriptions of this customer.' })
	@IsOptional()
	@IsUUID()
	readonly customerId?: ID;

	@ApiPropertyOptional({
		type: () => Boolean,
		description: 'Answer what the run would bill, per subscription and per currency, writing nothing.'
	})
	@IsOptional()
	@IsBoolean()
	readonly preview?: boolean;

	@ApiPropertyOptional({
		type: () => Boolean,
		description: 'Start the run and answer 202 with its operation; its progress and result are read from /operations/:id.'
	})
	@IsOptional()
	@IsBoolean()
	readonly async?: boolean;
}
