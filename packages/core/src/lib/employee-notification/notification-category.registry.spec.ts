import { EmployeeNotificationTypeEnum, INotificationCategoryDeclaration } from '@gauzy/contracts';
import {
	notificationCategoryFilingOf,
	registeredNotificationCategories,
	registerNotificationCategories,
	withdrawNotificationCategories
} from './notification-category.registry';

const ACME = '@acme/plugin-leave';
const OTHER = '@acme/plugin-payroll';

function category(overrides: Partial<INotificationCategoryDeclaration> = {}): INotificationCategoryDeclaration {
	return {
		key: 'acme-leave.request',
		owner: ACME,
		type: EmployeeNotificationTypeEnum.MEETING,
		label: 'Leave requests',
		...overrides
	};
}

describe('notification category registry', () => {
	afterEach(() => {
		withdrawNotificationCategories(ACME);
		withdrawNotificationCategories(OTHER);
	});

	it('lists what a package declared, by key, with nothing else loaded', () => {
		registerNotificationCategories([
			category({ key: 'acme-leave.request' }),
			category({ key: 'acme-leave.answer', label: 'Leave answers' })
		]);

		expect(registeredNotificationCategories().map((declared) => declared.key)).toEqual([
			'acme-leave.answer',
			'acme-leave.request'
		]);
	});

	it('lets the owner declare a category again, and refuses it to another package', () => {
		registerNotificationCategories([category()]);
		registerNotificationCategories([category({ label: 'Time off requests' })]);

		expect(() => registerNotificationCategories([category({ owner: OTHER })])).toThrow(
			`declared by ${ACME}, so ${OTHER} cannot declare it`
		);
		expect(registeredNotificationCategories()).toEqual([category({ label: 'Time off requests' })]);
	});

	it('lists copies, so a caller changing one changes nothing that is declared', () => {
		registerNotificationCategories([category()]);

		const [listed] = registeredNotificationCategories();
		listed.key = 'acme-leave.answer';
		listed.owner = OTHER;

		expect(notificationCategoryFilingOf('acme-leave.request')).toEqual({
			type: EmployeeNotificationTypeEnum.MEETING,
			category: 'acme-leave.request'
		});
		expect(withdrawNotificationCategories(ACME)).toBe(1);
	});

	it('refuses one new key under two owners in the same batch, and declares nothing of it', () => {
		expect(() => registerNotificationCategories([category(), category({ owner: OTHER })])).toThrow(
			`declared by ${ACME}, so ${OTHER} cannot declare it`
		);
		expect(registeredNotificationCategories()).toEqual([]);
	});

	it.each([
		['a platform kind', 'Assignment'],
		['a capital letter', 'Acme.request'],
		['a space', 'acme leave'],
		['an empty word', 'acme..request'],
		['nothing', ''],
		['more than the column holds', `acme.${'x'.repeat(60)}`]
	])('refuses a key with %s, and declares nothing of the batch', (_, key) => {
		expect(() =>
			registerNotificationCategories([category({ key: 'acme-leave.answer' }), category({ key })])
		).toThrow('is not a notification category key');
		expect(registeredNotificationCategories()).toEqual([]);
	});

	it('refuses a declaration without a platform kind, an owner or a label', () => {
		expect(() =>
			registerNotificationCategories([category({ type: 'Leave' as EmployeeNotificationTypeEnum })])
		).toThrow('names no platform kind');
		expect(() => registerNotificationCategories([category({ owner: '' })])).toThrow(
			'needs its owner and its label'
		);
		expect(() => registerNotificationCategories([category({ label: '' })])).toThrow(
			'needs its owner and its label'
		);
	});

	it('files a platform kind as itself, and a declared category as its kind with its key', () => {
		registerNotificationCategories([category()]);

		expect(notificationCategoryFilingOf(EmployeeNotificationTypeEnum.ASSIGNMENT)).toEqual({
			type: EmployeeNotificationTypeEnum.ASSIGNMENT,
			category: null
		});
		expect(notificationCategoryFilingOf('acme-leave.request')).toEqual({
			type: EmployeeNotificationTypeEnum.MEETING,
			category: 'acme-leave.request'
		});
	});

	it('knows no category of a package that is not loaded', () => {
		registerNotificationCategories([category()]);
		withdrawNotificationCategories(ACME);

		expect(() => notificationCategoryFilingOf('acme-leave.request')).toThrow(
			'No loaded package declares the notification category "acme-leave.request"'
		);
	});

	it("withdraws one package's categories only", () => {
		registerNotificationCategories([category(), category({ key: 'acme-payroll.payslip', owner: OTHER })]);

		expect(withdrawNotificationCategories(ACME)).toBe(1);
		expect(registeredNotificationCategories().map((declared) => declared.key)).toEqual(['acme-payroll.payslip']);
	});
});
