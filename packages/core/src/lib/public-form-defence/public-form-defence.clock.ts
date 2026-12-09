/** The time the defence measures fill times and token ages with, in milliseconds since the epoch. */
export interface IPublicFormDefenceClock {
	now(): number;
}

/** The DI token of the defence's clock; `PublicFormDefenceModule` provides the system clock under it. */
export const PUBLIC_FORM_DEFENCE_CLOCK = 'PUBLIC_FORM_DEFENCE_CLOCK';

export const SYSTEM_PUBLIC_FORM_DEFENCE_CLOCK: IPublicFormDefenceClock = Object.freeze({
	now: () => Date.now()
});
