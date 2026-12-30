import { Injectable } from '@nestjs/common';
import { FindOptionsWhere } from 'typeorm';
import { DEFAULT_CHANGELOG_PLATFORM, IChangelog, IPagination } from '@gauzy/contracts';
import { CrudService, LegacyFindManyOptions } from '@gauzy/core';
import { Changelog } from './changelog.entity';
import { TypeOrmChangelogRepository } from './repository/type-orm-changelog.repository';
import { MikroOrmChangelogRepository } from './repository/mikro-orm-changelog.repository';

@Injectable()
export class ChangelogService extends CrudService<Changelog> {
	/**
	 * Upper bound for the public listing. The endpoint is unauthenticated and
	 * the consumers (What's New sidebar, login/register panels) only ever show
	 * a handful of entries, so an unbounded SELECT is all downside.
	 */
	private static readonly MAX_PUBLIC_ITEMS = 20;

	constructor(
		typeOrmChangelogRepository: TypeOrmChangelogRepository,
		mikroOrmChangelogRepository: MikroOrmChangelogRepository
	) {
		super(typeOrmChangelogRepository, mikroOrmChangelogRepository);
	}

	/**
	 * GET changelog entries for the public consumers, newest first.
	 *
	 * Ordering lives here, not in the clients: the seeded rows all share one
	 * creation date, so without `date DESC` the display order was whatever the
	 * database felt like returning.
	 *
	 * Every listing is scoped to one product: one table feeds the "What's new" of Gauzy, Ever Teams (which
	 * shares Gauzy's database) and other Ever products. A query that names no product lists Gauzy's, so the
	 * readers written before products existed keep seeing exactly what they saw.
	 *
	 * @param where filter (e.g. `{ isFeature: true, platform: 'ever-teams' }`), already validated/whitelisted by the controller
	 * @returns
	 */
	public async findAllChangelogs(where?: FindOptionsWhere<Changelog>): Promise<IPagination<IChangelog>> {
		// An absent query param can still surface as an `undefined`-valued key,
		// which TypeORM must never see in a `where`.
		const filter = Object.fromEntries(
			Object.entries(where ?? {}).filter(([, value]) => value !== undefined)
		) as FindOptionsWhere<Changelog>;
		return await this.findAll({
			where: { ...filter, platform: (filter.platform as string) ?? DEFAULT_CHANGELOG_PLATFORM },
			order: { date: 'DESC', createdAt: 'DESC' },
			take: ChangelogService.MAX_PUBLIC_ITEMS
		});
	}

	/**
	 * A page of entries, read by the entries' own columns only: an entry is every tenant's to read, the user, the
	 * tenant and the organization it is linked to are not.
	 *
	 * @param options The page, as the caller asked for it.
	 * @returns The entries, without any linked row.
	 */
	public async paginate(options?: LegacyFindManyOptions<Changelog>): Promise<IPagination<Changelog>> {
		return await super.paginate({
			where: this.ownColumnsOf(options?.where),
			order: this.ownColumnsOf(options?.order),
			skip: options?.skip,
			take: options?.take,
			withDeleted: options?.withDeleted
		});
	}

	/**
	 * Counts entries by their own columns only, as {@link paginate} reads them.
	 *
	 * @param where The filter, as the caller stated it.
	 * @returns The number of entries.
	 */
	public async countBy(where?: Parameters<CrudService<Changelog>['countBy']>[0]): Promise<number> {
		return await super.countBy(this.ownColumnsOf(where));
	}

	/**
	 * The part of a filter or an ordering that names columns of the entry itself.
	 *
	 * @param criteria The filter (one, or alternatives) or the ordering.
	 * @returns The same criteria without the members that reach a linked row.
	 */
	private ownColumnsOf<C>(criteria: C): C {
		if (Array.isArray(criteria)) {
			return criteria.map((alternative) => this.ownColumnsOf(alternative)) as unknown as C;
		}

		if (!criteria || typeof criteria !== 'object') {
			return criteria;
		}

		const own = Object.entries(criteria).filter(([name]) => this.isOwnColumn(name));

		return Object.fromEntries(own) as C;
	}

	/**
	 * @param name A property name.
	 * @returns True when it is a column of the entry, false for a relation or anything else.
	 */
	private isOwnColumn(name: string): boolean {
		const { columns, relations } = this.typeOrmRepository.metadata;
		const isColumn = columns.some((column) => column.propertyName === name);
		const isRelation = relations.some((relation) => relation.propertyName === name);

		return isColumn && !isRelation;
	}
}
