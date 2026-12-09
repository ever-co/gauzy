import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { Entity as MikroOrmEntity, MikroORM, PrimaryKey, Property } from '@mikro-orm/core';
import { Column, DataSource, Entity, PrimaryColumn } from 'typeorm';
import { DecimalString, RoundingMode } from '@gauzy/contracts';
import { parseMikroOrmColumnOptions } from '../../core/decorators/entity/column.helper';
import { MoneyService } from '../../money/money.service';
import { HalfUpRoundingStrategy, RoundingStrategy, roundingStrategies } from '../../money/rounding';
import { ColumnDecimalStringTransformerPipe } from './column-decimal-string-transformer.pipe';

/** Twenty-four significant digits: a JavaScript number keeps about fifteen of them. */
const BEYOND_NUMBER_PRECISION = '123456789012.123456789012';

/**
 * The round trips store the decimal in a text column. PostgreSQL and MySQL hand a numeric column over as text, which
 * is what this stands for; SQLite's own numeric columns keep fifteen significant digits whatever the ORM does.
 */
@Entity('decimal_string_fixture')
class TypeOrmDecimalFixture {
	@PrimaryColumn({ type: 'varchar' })
	id!: string;

	@Column({ type: 'text', nullable: true, transformer: new ColumnDecimalStringTransformerPipe(24, 12) })
	factor?: string;
}

@MikroOrmEntity({ tableName: 'decimal_string_fixture' })
class MikroOrmDecimalFixture {
	@PrimaryKey({ type: 'string' })
	id!: string;

	@Property(
		parseMikroOrmColumnOptions({
			type: 'text',
			options: { nullable: true, transformer: new ColumnDecimalStringTransformerPipe(24, 12) }
		}) as object
	)
	factor?: string;
}

describe('ColumnDecimalStringTransformerPipe', () => {
	const pipe = new ColumnDecimalStringTransformerPipe(24, 12);

	it('keeps every digit of a decimal beyond the precision of a number, both ways', () => {
		expect(Number(BEYOND_NUMBER_PRECISION).toString()).not.toBe(BEYOND_NUMBER_PRECISION);
		expect(pipe.to(BEYOND_NUMBER_PRECISION)).toBe(BEYOND_NUMBER_PRECISION);
		expect(pipe.from(BEYOND_NUMBER_PRECISION)).toBe(BEYOND_NUMBER_PRECISION);
	});

	it('reads the text PostgreSQL and MySQL hand over, and the number SQLite hands over, as one canonical string', () => {
		expect(pipe.from('12.000000000000')).toBe('12');
		expect(pipe.from(12)).toBe('12');
		expect(pipe.from(0.25)).toBe('0.25');
		expect(pipe.from(1e-7)).toBe('0.0000001');
	});

	it('leaves an unstated value out of the statement and keeps null', () => {
		expect(pipe.to(undefined)).toBeUndefined();
		expect(pipe.to(null)).toBeNull();
		expect(pipe.from(null)).toBeNull();
		expect(pipe.from(undefined)).toBeNull();
	});

	it('refuses a value that is not an exact decimal the column can hold', () => {
		expect(() => pipe.to('twelve')).toThrow(BadRequestException);
		expect(() => pipe.to('1.0000000000001')).toThrow(BadRequestException);
		expect(() => pipe.to(Number.NaN)).toThrow(BadRequestException);
	});

	it('holds what numeric(24,12) holds and refuses one integer digit more, which the database would refuse', () => {
		expect(pipe.to('999999999999.999999999999')).toBe('999999999999.999999999999');
		expect(pipe.to('-999999999999.999999999999')).toBe('-999999999999.999999999999');
		expect(() => pipe.to('1000000000000')).toThrow(BadRequestException);
		expect(pipe.from('1000000000000')).toBe('999999999999.999999999999');
	});

	it('reads a value SQLite rounded past the column as the closest value the column can store again', () => {
		const stored = [1000000000000, -1000000000000, 1e21, 0.1 + 0.2, 5e-13, 1e-13];

		const read = stored.map((value) => pipe.from(value));

		expect(read).toEqual([
			'999999999999.999999999999',
			'-999999999999.999999999999',
			'999999999999.999999999999',
			'0.3',
			'0.000000000001',
			'0'
		]);
		read.forEach((decimal) => expect(pipe.to(decimal)).toBe(decimal));
	});

	it('reads what is not a decimal as null, and never refuses a read', () => {
		expect(pipe.from('twelve')).toBeNull();
		expect(pipe.from(Number.POSITIVE_INFINITY)).toBeNull();
	});

	it('expands a number printed with an exponent digit for digit, and refuses one the column cannot hold', () => {
		expect(pipe.to(1e-12)).toBe('0.000000000001');
		expect(pipe.to(-2.5e-8)).toBe('-0.000000025');
		expect(pipe.from(1e-7)).toBe('0.0000001');
		expect(() => pipe.to(1.5e-12)).toThrow(BadRequestException);
		expect(() => pipe.to(1e-13)).toThrow(BadRequestException);
		expect(() => pipe.to(1e21)).toThrow(BadRequestException);
	});

	describe('when the installation rounds money with a policy of its own', () => {
		const halfUp = new HalfUpRoundingStrategy();
		/** Rounds every value down, whatever mode the caller asks for. */
		const roundDown: RoundingStrategy = {
			key: 'spec-round-down',
			round: (amount: DecimalString, decimals: number) => halfUp.round(amount, decimals, RoundingMode.DOWN),
			allocate: (amount: DecimalString, weights: readonly DecimalString[], decimals: number) =>
				halfUp.allocate(amount, weights, decimals, RoundingMode.DOWN),
			roundToIncrement: (amount: DecimalString, increment: DecimalString, decimals: number) =>
				halfUp.roundToIncrement(amount, increment, decimals, RoundingMode.DOWN)
		};
		let previousKey: string;

		beforeEach(() => {
			previousKey = roundingStrategies.active.key;
			const money = new MoneyService();
			money.registerRoundingStrategy(roundDown);
			money.useRoundingStrategy(roundDown.key);
		});

		afterEach(() => {
			// The registry is installation-wide: put back the strategy the cases after this one expect.
			roundingStrategies.use(previousKey);
		});

		it('still reads a value SQLite stored with more digits than the column holds half up', () => {
			// Control: money now rounds these down.
			expect(roundingStrategies.active.round('0.0000000000005', 12, RoundingMode.HALF_UP)).toBe('0.000000000000');

			expect(pipe.from(5e-13)).toBe('0.000000000001');
			expect(pipe.from(2 / 3)).toBe('0.666666666667');
			expect(pipe.from(-2 / 3)).toBe('-0.666666666667');
		});
	});

	it('takes the limits of the column it serves', () => {
		const money = new ColumnDecimalStringTransformerPipe(20, 6);

		expect(money.to('99999999999999.999999')).toBe('99999999999999.999999');
		expect(() => money.to('100000000000000')).toThrow(BadRequestException);
		expect(() => money.to('0.0000001')).toThrow(BadRequestException);
	});

	describe('saved and read through TypeORM', () => {
		let dataSource: DataSource;

		beforeAll(async () => {
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: ':memory:',
				entities: [TypeOrmDecimalFixture],
				synchronize: true,
				logging: false
			});
			await dataSource.initialize();
		});

		afterAll(async () => {
			await dataSource?.destroy();
		});

		it('reads back the exact decimal it saved, as a string', async () => {
			const repository = dataSource.getRepository(TypeOrmDecimalFixture);
			await repository.save({ id: 'case', factor: BEYOND_NUMBER_PRECISION });

			const loaded = await repository.findOneByOrFail({ id: 'case' });

			expect(loaded.factor).toBe(BEYOND_NUMBER_PRECISION);
		});
	});

	describe('saved and read through MikroORM', () => {
		let orm: MikroORM;

		beforeAll(async () => {
			orm = await MikroORM.init({
				driver: BetterSqliteDriver,
				dbName: ':memory:',
				entities: [MikroOrmDecimalFixture],
				allowGlobalContext: true,
				discovery: { warnWhenNoEntities: false }
			});
			await orm.schema.createSchema();
		});

		afterAll(async () => {
			await orm?.close(true);
		});

		it('reads back the exact decimal it saved, as a string', async () => {
			const em = orm.em.fork();
			em.persist(em.create(MikroOrmDecimalFixture, { id: 'case', factor: BEYOND_NUMBER_PRECISION }));
			await em.flush();
			em.clear();

			const loaded = await em.findOneOrFail(MikroOrmDecimalFixture, { id: 'case' });

			expect(loaded.factor).toBe(BEYOND_NUMBER_PRECISION);
		});
	});
});
