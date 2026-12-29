import { HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WEB_TIMER_DISABLED } from '@gauzy/contracts';
import { ErrorHandlingService, TimeTrackerService } from '@gauzy/ui-core/core';
import { TimeTrackerComponent } from './time-tracker.component';
import { TimeTrackerModule } from '../time-tracker.module';

/**
 * TimeTrackerService runs its clock in a Web Worker when `Worker` exists and skips it otherwise, but
 * its `ngOnDestroy` terminates the worker unconditionally. jsdom has no `Worker`, so TestBed teardown
 * threw. Browsers always have one; give the test environment the same, as an inert stand-in.
 */
class WorkerStub {
	onmessage: ((event: MessageEvent) => void) | null = null;
	postMessage(): void {}
	terminate(): void {}
}

describe('TimeTrackerComponent', () => {
	let component: TimeTrackerComponent;
	let fixture: ComponentFixture<TimeTrackerComponent>;
	const originalWorker = (globalThis as any).Worker;
	beforeAll(() => {
		(globalThis as any).Worker = WorkerStub;
	});
	afterAll(() => {
		(globalThis as any).Worker = originalWorker;
	});
	beforeEach(async () => {
		await TestBed.configureTestingModule({
			// Not standalone: import its NgModule; `forRoot()` also provides TimeTrackerService, as the app does.
			imports: [TimeTrackerModule.forRoot()],
			teardown: { destroyAfterEach: false }
		}).compileComponents();
	});
	beforeEach(() => {
		fixture = TestBed.createComponent(TimeTrackerComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});

	it("leaves the timer stopped and shows the server's reason when the organization turned the web timer off", async () => {
		const timer = TestBed.inject(TimeTrackerService);
		const handleError = jest.spyOn(TestBed.inject(ErrorHandlingService), 'handleError').mockImplementation();
		const refusal = { code: WEB_TIMER_DISABLED, message: "The web app's timer is turned off" };

		const start = component.toggleTimer(true);
		TestBed.inject(HttpTestingController)
			.expectOne(({ url }) => url.endsWith('/timesheet/timer/start'))
			.flush(refusal, { status: 403, statusText: 'Forbidden' });
		await start;

		expect(timer.running).toBe(false);
		expect(component.running).toBe(false);
		expect(component.isDisable).toBe(false);
		expect(handleError).toHaveBeenCalledTimes(1);
		expect(handleError.mock.calls[0][0]).toMatchObject({ status: 403, error: refusal });
	});
});
