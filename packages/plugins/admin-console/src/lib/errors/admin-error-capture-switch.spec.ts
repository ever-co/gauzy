/**
 * The deployment's switch for the error log's capture: off unless exactly `true`, whatever the tenants' toggles say.
 */
import { ADMIN_ERROR_CAPTURE_ENV, isAdminErrorCaptureEnabled } from './admin-error-capture-switch';

describe('isAdminErrorCaptureEnabled', () => {
	it('is on for exactly true', () => {
		expect(isAdminErrorCaptureEnabled({ [ADMIN_ERROR_CAPTURE_ENV]: 'true' })).toBe(true);
	});

	it.each([
		['unset', undefined],
		['empty', ''],
		['false', 'false']
	])('is off, silently, when %s', (_name, value) => {
		const warn = jest.fn();

		expect(isAdminErrorCaptureEnabled({ [ADMIN_ERROR_CAPTURE_ENV]: value }, warn)).toBe(false);
		expect(warn).not.toHaveBeenCalled();
	});

	it.each(['TRUE', ' true', '1', 'on'])('is off for %j, and says so once', (value) => {
		const warn = jest.fn();

		expect(isAdminErrorCaptureEnabled({ [ADMIN_ERROR_CAPTURE_ENV]: value }, warn)).toBe(false);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining(ADMIN_ERROR_CAPTURE_ENV));
	});

	it('never repeats a value it does not understand', () => {
		const warn = jest.fn();

		isAdminErrorCaptureEnabled({ [ADMIN_ERROR_CAPTURE_ENV]: 'planted-switch-value-7f3a' }, warn);

		expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('planted-switch-value-7f3a'));
	});
});
