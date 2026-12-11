import { InviteStatusEnum } from '@gauzy/contracts';
import { halfLifeOf, isReminderDue, reminderClaimLapsedBefore, reminderClaimTime } from './invite-reminder';

const DAY = 24 * 3600 * 1000;
const SENT = new Date('2026-12-01T09:00:00.000Z');
const EXPIRES = new Date(SENT.getTime() + 14 * DAY);

/** Marie's invitation to Acme, sent on 1 December for two weeks. */
function invitation(overrides: Record<string, unknown> = {}) {
	return {
		createdAt: SENT,
		expireDate: EXPIRES,
		status: InviteStatusEnum.INVITED,
		reminderSentAt: null,
		code: '123456',
		...overrides
	} as any;
}

describe('invitation reminder rules', () => {
	it('puts the half of the life halfway between the send and the expiry', () => {
		expect(halfLifeOf(invitation())).toEqual(new Date('2026-12-08T09:00:00.000Z'));
		expect(halfLifeOf(invitation({ expireDate: null }))).toBeNull();
	});

	it('reminds a pending invitation once it passes the half of its life, until it lapses', () => {
		expect(isReminderDue(invitation(), new Date('2026-12-08T08:59:59.000Z'))).toBe(false);
		expect(isReminderDue(invitation(), new Date('2026-12-08T09:00:00.000Z'))).toBe(true);
		expect(isReminderDue(invitation(), new Date('2026-12-14T09:00:00.000Z'))).toBe(true);
		expect(isReminderDue(invitation(), new Date('2026-12-15T09:00:00.000Z'))).toBe(false);
	});

	it('never reminds twice, nor an answered invitation, one that never lapses or one without a code', () => {
		const at = new Date('2026-12-10T09:00:00.000Z');

		expect(isReminderDue(invitation({ reminderSentAt: new Date('2026-12-08T10:00:00.000Z') }), at)).toBe(false);
		expect(isReminderDue(invitation({ status: InviteStatusEnum.ACCEPTED }), at)).toBe(false);
		expect(isReminderDue(invitation({ status: InviteStatusEnum.REJECTED }), at)).toBe(false);
		expect(isReminderDue(invitation({ expireDate: null }), at)).toBe(false);
		expect(isReminderDue(invitation({ code: null }), at)).toBe(false);
	});

	it('claims a reminder to the second', () => {
		expect(reminderClaimTime(new Date('2026-12-08T09:00:00.987Z'))).toEqual(new Date('2026-12-08T09:00:00.000Z'));
	});

	it('lets a claim lapse a quarter of an hour after it was taken, before the next hourly pass', () => {
		expect(reminderClaimLapsedBefore(new Date('2026-12-08T10:00:00.987Z'))).toEqual(
			new Date('2026-12-08T09:45:00.000Z')
		);
	});
});
