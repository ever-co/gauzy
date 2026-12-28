import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { readFileSync } from 'fs';
import { join } from 'path';
import { IMeasuredSettings, WhatIsMeasuredComponent } from './what-is-measured.component';

const EN = JSON.parse(readFileSync(join(__dirname, '../../../../../ui-core/i18n/assets/i18n/en.json'), 'utf8'));

/** The panel says what the timer measures, in the words people read. */
describe('WhatIsMeasuredComponent', () => {
	let fixture: ComponentFixture<WhatIsMeasuredComponent>;

	const everythingOn: IMeasuredSettings = {
		isLogout: false,
		timeTrackingControls: true,
		measureActivityLevel: true,
		allowScreenshotCapture: true,
		allowTrackInactivity: true,
		inactivityTimeLimit: 15,
		activityProofDuration: 2,
		isRemoveIdleTime: true
	};

	beforeEach(() => {
		TestBed.configureTestingModule({ imports: [WhatIsMeasuredComponent] });
		const translate = TestBed.inject(TranslateService);
		translate.setTranslation('en', EN);
		translate.use('en');
		fixture = TestBed.createComponent(WhatIsMeasuredComponent);
	});

	const show = (settings: IMeasuredSettings | null, period = 10, random = false) => {
		fixture.componentRef.setInput('settings', settings);
		fixture.componentRef.setInput('updatePeriod', period);
		fixture.componentRef.setInput('randomScreenshotTime', random);
		fixture.detectChanges();
	};
	/** The statements of a row, as read on screen. */
	const says = (row: 'screenshots' | 'activity-level' | 'inactivity'): string[] =>
		Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll(`.${row} dd`)).map((line) =>
			line.textContent.trim()
		);

	it('states what is measured, with the numbers the timer uses', () => {
		show(everythingOn);

		expect(fixture.nativeElement.querySelector('h6').textContent).toBe('What is measured');
		expect(says('screenshots')).toEqual(['Taken every 10 min']);
		expect(says('activity-level')).toEqual([
			'How much of the time the keyboard or mouse is in use, not which keys are pressed'
		]);
		expect(says('inactivity')).toEqual([
			'After 15 min without input the timer asks if you are still working, and stops if there is no answer within 2 min',
			'The inactive time is removed from the tracked time'
		]);
	});

	it('states what is not measured', () => {
		show({
			...everythingOn,
			measureActivityLevel: false,
			allowScreenshotCapture: false,
			allowTrackInactivity: false
		});

		expect(says('screenshots')).toEqual(['Not taken']);
		expect(says('activity-level')).toEqual(['Not measured, keyboard and mouse input is not counted']);
		expect(says('inactivity')).toEqual(['Not detected']);
	});

	it('says when screenshots are taken at random times, and follows a period picked on the same page', () => {
		show(everythingOn, 10, true);
		expect(says('screenshots')).toEqual(['Taken at random times, at most 10 min apart']);

		show(everythingOn, 5, true);
		expect(says('screenshots')).toEqual(['Taken at random times, at most 5 min apart']);
	});

	it('leaves the inactive time out when it stays in the tracked time', () => {
		show({ ...everythingOn, isRemoveIdleTime: false });

		expect(says('inactivity')).toHaveLength(1);
	});

	it.each<[string, IMeasuredSettings | null]>([
		['the organization does not have the controls', { ...everythingOn, timeTrackingControls: false }],
		['the user was never read with their features', { ...everythingOn, timeTrackingControls: undefined }],
		['nobody is signed in', { ...everythingOn, isLogout: true }],
		['no settings were read', null]
	])('shows nothing when %s', (_label, settings) => {
		show(settings);

		expect(fixture.nativeElement.textContent.trim()).toBe('');
	});
});
