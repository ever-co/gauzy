import { parameterMismatch } from './bound-parameters';

describe('parameterMismatch on PostgreSQL', () => {
	it('binds one value to each position', () => {
		expect(parameterMismatch('postgres', 'UPDATE "t" SET "a" = $1 WHERE "b" = $2', ['x', 'y'])).toBeNull();
	});

	it('binds one value to a position written twice', () => {
		expect(parameterMismatch('postgres', 'UPDATE "t" SET "a" = $1 WHERE "b" = $1', ['x'])).toBeNull();
	});

	it('refuses a position the values do not reach, even when the count of positions matches', () => {
		expect(parameterMismatch('postgres', 'UPDATE "t" SET "a" = $1 WHERE "b" = $3', ['x', 'y'])).toBe(
			'placeholders $1, $3 for 2 parameters'
		);
	});

	it('refuses a value no position takes', () => {
		expect(parameterMismatch('postgres', 'UPDATE "t" SET "a" = $1', ['x', 'y'])).toBe(
			'placeholders $1 for 2 parameters'
		);
	});

	it('reads no placeholder inside a string literal', () => {
		expect(parameterMismatch('postgres', `UPDATE "t" SET "a" = '$2' WHERE "b" = $1`, ['x'])).toBeNull();
	});
});

describe('parameterMismatch on MySQL', () => {
	it('binds one value to each placeholder', () => {
		expect(parameterMismatch('mysql', 'UPDATE `t` SET `a` = ? WHERE `b` = ?', ['x', 'x'])).toBeNull();
	});

	it('refuses a placeholder no value takes', () => {
		expect(parameterMismatch('mysql', 'UPDATE `t` SET `a` = ? WHERE `b` = ?', ['x'])).toBe(
			'2 placeholders for 1 parameters'
		);
	});
});
