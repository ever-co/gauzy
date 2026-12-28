import { parseSentrySampleRate } from './sentry-sample-rate';

describe('parseSentrySampleRate', () => {
	it.each([
		['0.1', 0.1],
		['0.25', 0.25],
		['0', 0],
		['1', 1],
		['1.0', 1],
		[' 0.1 ', 0.1]
	])('reads %j as %d', (value, rate) => {
		expect(parseSentrySampleRate(value)).toBe(rate);
	});

	it.each([
		[''],
		[' '],
		[undefined],
		[null],
		['DOCKER_SENTRY_TRACES_SAMPLE_RATE'],
		['often'],
		['1%'],
		['0,1'],
		['5'],
		['-0.1'],
		['Infinity']
	])('falls back to 0.01 for %j', (value) => {
		expect(parseSentrySampleRate(value)).toBe(0.01);
	});
});
