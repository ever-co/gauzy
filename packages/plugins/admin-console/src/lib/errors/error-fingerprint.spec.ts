import { AdminErrorKind } from '@gauzy/contracts';
import {
	errorFingerprintOf,
	FINGERPRINT_FRAMES,
	IErrorFingerprintInput,
	normalizeErrorMessage,
	normalizeFrame
} from './error-fingerprint';

const FIRST_INVOICE = '4c1b7d1e-1f7a-4f60-9a51-1c7d2d6b8a01';
const SECOND_INVOICE = '7e2a9c10-3b4d-4e5f-8a6b-0c1d2e3f4a5b';

/** The frames of one failure, as a build installed in the given folder reports them, on the given lines. */
function framesIn(folder: string, line: number): string[] {
	return [
		`at InvoiceService.findOne (${folder}/packages/core/src/lib/invoice/invoice.service.js:${line}:17)`,
		`at async InvoiceController.findById (${folder}/packages/core/src/lib/invoice/invoice.controller.js:${line + 40}:9)`,
		`at ${folder}/node_modules/@nestjs/core/router/router-execution-context.js:46:28`
	];
}

function httpFailure(facts: Partial<IErrorFingerprintInput> = {}): IErrorFingerprintInput {
	return {
		kind: AdminErrorKind.HTTP,
		errorType: 'TypeError',
		message: `Invoice ${FIRST_INVOICE} has no currency "EUR" for amount 120.50`,
		frames: framesIn('/srv/gauzy', 120),
		routeOrJob: 'GET /api/invoices/:id',
		...facts
	};
}

describe('normalizeErrorMessage', () => {
	it('replaces quoted values, ids and numbers with placeholders', () => {
		expect(normalizeErrorMessage(`Invoice ${FIRST_INVOICE} has no currency "EUR" for amount 120.50`)).toBe(
			'Invoice {id} has no currency "{value}" for amount {n}'
		);
		expect(normalizeErrorMessage(`Cannot read properties of undefined (reading 'name') at 0x1f`)).toBe(
			`Cannot read properties of undefined (reading "{value}") at {n}`
		);
	});

	it('collapses white space and keeps at most 512 characters', () => {
		expect(normalizeErrorMessage('  Upstream\n\tfailed  ')).toBe('Upstream failed');
		expect(normalizeErrorMessage('x'.repeat(600))).toHaveLength(512);
	});
});

describe('normalizeFrame', () => {
	it('keeps the function and the file name, without folder, extension, line or column', () => {
		expect(normalizeFrame('at InvoiceService.findOne (/srv/gauzy/dist/invoice.service.js:120:17)')).toBe(
			'InvoiceService.findOne (invoice.service)'
		);
		expect(normalizeFrame('at async Job.run (C:\\gauzy\\dist\\billing.job.ts:9:3)')).toBe('Job.run (billing.job)');
		expect(normalizeFrame('at /srv/gauzy/dist/main.mjs:1:1')).toBe('main');
		expect(normalizeFrame('at new Promise (<anonymous>)')).toBe('new Promise (<anonymous>)');
	});
});

describe('errorFingerprintOf', () => {
	it('is a SHA-256 in hex', () => {
		expect(errorFingerprintOf(httpFailure())).toMatch(/^[\da-f]{64}$/);
	});

	it('is the same for the same failure on every call', () => {
		expect(errorFingerprintOf(httpFailure())).toBe(errorFingerprintOf(httpFailure()));
	});

	it('is the same whatever record, value or number the message carried', () => {
		const other = httpFailure({ message: `Invoice ${SECOND_INVOICE} has no currency "USD" for amount 9` });

		expect(errorFingerprintOf(other)).toBe(errorFingerprintOf(httpFailure()));
	});

	it('is the same on another host, another install folder and another release that moved the lines', () => {
		const elsewhere = httpFailure({ frames: framesIn('C:/Program Files/Gauzy/resources/app', 133) });

		expect(errorFingerprintOf(elsewhere)).toBe(errorFingerprintOf(httpFailure()));
	});

	it('is the same for an HTTP failure reached by another route', () => {
		const otherRoute = httpFailure({ routeOrJob: 'GET /api/invoices/:id/download' });

		expect(errorFingerprintOf(otherRoute)).toBe(errorFingerprintOf(httpFailure()));
	});

	it('reads the top five frames only', () => {
		const frames = Array.from(
			{ length: FINGERPRINT_FRAMES },
			(_, index) => `at Step${index}.run (/app/step.js:1:1)`
		);
		const deeper = httpFailure({ frames: [...frames, 'at Caller.one (/app/one.js:1:1)'] });
		const otherCaller = httpFailure({ frames: [...frames, 'at Caller.two (/app/two.js:1:1)'] });

		expect(errorFingerprintOf(deeper)).toBe(errorFingerprintOf(otherCaller));
	});

	it.each([
		['type', { errorType: 'RangeError' }],
		['message', { message: 'Invoice has no lines' }],
		['frames', { frames: ['at PaymentService.capture (/srv/gauzy/payment.service.js:1:1)'] }],
		['kind', { kind: AdminErrorKind.JOB }]
	])('changes with the %s', (_part, facts: Partial<IErrorFingerprintInput>) => {
		expect(errorFingerprintOf(httpFailure(facts))).not.toBe(errorFingerprintOf(httpFailure()));
	});

	it('tells the failures of two jobs apart, and two runs of one job not', () => {
		const job = (routeOrJob: string) =>
			httpFailure({ kind: AdminErrorKind.JOB, message: 'timed out', frames: [], routeOrJob });

		expect(errorFingerprintOf(job('invoice-reminders'))).not.toBe(errorFingerprintOf(job('subscription-billing')));
		expect(errorFingerprintOf(job('invoice-reminders'))).toBe(errorFingerprintOf(job('invoice-reminders')));
	});

	it('is the fingerprint the fixed parts give, so it holds from one release to the next', () => {
		const fixed: IErrorFingerprintInput = {
			kind: AdminErrorKind.HTTP,
			errorType: 'Error',
			message: 'Upstream failed',
			frames: [],
			routeOrJob: null
		};

		expect(errorFingerprintOf(fixed)).toBe('4ed78b121250c9e4cb4a3bd13645daded11744bc56735f2853e4a4ca5fe1a7c1');
	});
});
