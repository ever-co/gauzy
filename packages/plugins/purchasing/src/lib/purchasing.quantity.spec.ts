import { openLineQuantity } from './purchasing.quantity';

describe('openLineQuantity', () => {
	it('answers the ordered quantity of a line nothing arrived against', () => {
		expect(openLineQuantity('10', '0', '0')).toBe('10.000000');
	});

	it('counts damaged units against the order like good ones', () => {
		expect(openLineQuantity('10', '6', '1.5')).toBe('2.500000');
	});

	it('answers zero for a line received in full', () => {
		expect(openLineQuantity('10', '10', '0')).toBe('0.000000');
	});

	it('answers zero, never a negative remainder, for a line received past its quantity', () => {
		expect(openLineQuantity('10', '11', '0')).toBe('0.000000');
	});

	it('reads counters stored as numbers or left empty', () => {
		expect(openLineQuantity(10, null, undefined)).toBe('10.000000');
	});
});
