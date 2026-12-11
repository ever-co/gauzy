import { BadRequestException } from '@nestjs/common';
import { INVITE_ADDRESS_FILE_MAX_BYTES, INVITE_ADDRESS_FILE_MAX_ROWS } from '@gauzy/contracts';
import { addressesOfBatch, readAddressFile } from './invite-address-file';

describe('file of invitation addresses', () => {
	it('reads one address per line, whatever the line breaks', () => {
		const text = 'marie@example.com\r\nleon@example.com\rnadia@example.com\n\n';

		expect(readAddressFile(text)).toEqual(['marie@example.com', 'leon@example.com', 'nadia@example.com']);
	});

	it('reads the rows of a CSV file, skips its header row and keeps a row without an address to answer it', () => {
		const text = [
			'Name;Email',
			'"Marie Curie";"marie@example.com"',
			'Leon,leon@example.com,leon.home@example.com',
			'Nadia\tnot-an-address',
			' , '
		].join('\n');

		expect(readAddressFile(text)).toEqual([
			'marie@example.com',
			'leon@example.com',
			'leon.home@example.com',
			'Nadia'
		]);
	});

	it('never splits a quoted cell, so an address written inside a note is no recipient of its own', () => {
		const text = [
			'Name,Email,Note',
			'"Doe, Marie","marie@example.com","Manager: boss@example.com, ext. 12"',
			'"Leon ""Lee"" Martin",leon@example.com,"First line',
			'nadia@example.com on the second line"'
		].join('\r\n');

		expect(readAddressFile(text)).toEqual([
			'marie@example.com',
			'Manager: boss@example.com, ext. 12',
			'leon@example.com',
			'First line\r\nnadia@example.com on the second line'
		]);
	});

	it('takes off only the quotes that wrap a whole cell, and keeps an apostrophe of an address', () => {
		const rows = ["'marie@example.com", "'leon@example.com'", 'nadia@example.com"', ' "sofia@example.com" '];
		const text = rows.join('\n');

		expect(readAddressFile(text)).toEqual([
			"'marie@example.com",
			'leon@example.com',
			'nadia@example.com"',
			'sofia@example.com'
		]);
	});

	it('keeps a first row without an address unless it names the column of addresses', () => {
		expect(readAddressFile('not-an-address\nmarie@example.com')).toEqual(['not-an-address', 'marie@example.com']);
		expect(readAddressFile('not-an-address')).toEqual(['not-an-address']);
		expect(readAddressFile('E-mail address\nmarie@example.com')).toEqual(['marie@example.com']);
		expect(readAddressFile('First name,Mail\nMarie,marie@example.com')).toEqual(['marie@example.com']);
	});

	it('refuses a quote left open at the end of the file, and reads a quoted cell closed on a later line', () => {
		expect(() => readAddressFile('"marie@example.com\nleon@example.com')).toThrow(BadRequestException);
		expect(() => readAddressFile('marie@example.com\n"Leon ""Lee')).toThrow(BadRequestException);

		expect(readAddressFile('"marie@example.com\n"\nleon@example.com')).toEqual([
			'marie@example.com',
			'leon@example.com'
		]);
	});

	it('refuses a file heavier than the limit', () => {
		const text = 'a'.repeat(INVITE_ADDRESS_FILE_MAX_BYTES + 1);

		expect(() => readAddressFile(text)).toThrow(BadRequestException);
	});

	it('refuses a file with more addresses than the limit, and reads one at the limit', () => {
		const rowsAt = (count: number) =>
			Array.from({ length: count }, (_, index) => `member${index}@example.com`).join('\n');

		expect(readAddressFile(rowsAt(INVITE_ADDRESS_FILE_MAX_ROWS))).toHaveLength(INVITE_ADDRESS_FILE_MAX_ROWS);
		expect(() => readAddressFile(rowsAt(INVITE_ADDRESS_FILE_MAX_ROWS + 1))).toThrow(BadRequestException);
	});

	it('puts the typed addresses first and gives each address once, whatever its case', () => {
		const addresses = addressesOfBatch([' Marie@Example.com ', ''], 'marie@example.com\nleon@example.com');

		expect(addresses).toEqual(['Marie@Example.com', 'leon@example.com']);
	});

	it('answers the typed addresses alone when no file is sent', () => {
		expect(addressesOfBatch(['marie@example.com'])).toEqual(['marie@example.com']);
		expect(addressesOfBatch(undefined)).toEqual([]);
	});
});
