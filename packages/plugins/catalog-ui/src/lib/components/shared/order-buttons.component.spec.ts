import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { TablerIconsModule } from '@gauzy/ui-core/icons';
import { OrderButtonsComponent } from './order-buttons.component';

describe('The buttons that order a list', () => {
	function draw(index: number, count: number) {
		TestBed.configureTestingModule({
			imports: [OrderButtonsComponent, TablerIconsModule],
			providers: [provideTranslateService()]
		});
		const fixture = TestBed.createComponent(OrderButtonsComponent);
		const moves: number[] = [];
		fixture.componentInstance.moveBy.subscribe((step) => moves.push(step));
		fixture.componentRef.setInput('name', 'Enamel mug');
		fixture.componentRef.setInput('index', index);
		fixture.componentRef.setInput('count', count);
		fixture.detectChanges();
		const button = (name: string) =>
			(fixture.nativeElement as HTMLElement).querySelector(`[data-test="${name}"]`) as HTMLButtonElement;
		return { button, moves };
	}

	// A name the app's icon set does not know draws nothing, and the button has no other text.
	it.each(['up', 'down', 'remove'])('draw an icon the app has: %s', (name) => {
		expect(draw(1, 3).button(name).querySelector('svg')).not.toBeNull();
	});

	it('move the entry one place either way, but not past the ends', () => {
		const { button, moves } = draw(0, 2);

		button('up').click();
		expect(moves).toEqual([]);

		button('down').click();
		expect(moves).toEqual([1]);
	});
});
