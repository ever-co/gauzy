import { inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { CountryService, CurrencyService } from '@gauzy/ui-core/core';
import { ITaxOption } from '../components/tax-select.component';

function options(rows: ReadonlyArray<{ isoCode: string; name: string }>): ITaxOption[] {
	return rows
		.filter(({ isoCode }) => !!isoCode)
		.map(({ isoCode, name }) => ({ value: isoCode, label: `${name} (${isoCode})` }))
		.sort((left, right) => left.label.localeCompare(right.label));
}

/** The countries and currencies the tax forms choose from, as the app already keeps them. */
@Injectable({ providedIn: 'root' })
export class TaxPlacesService {
	private readonly countryService = inject(CountryService);
	private readonly currencyService = inject(CurrencyService);

	readonly countries = toSignal(
		this.countryService.countries$.pipe(
			map((rows) => options(rows.map(({ isoCode, country }) => ({ isoCode, name: country }))))
		),
		{ initialValue: [] }
	);
	readonly currencies = toSignal(
		this.currencyService.currencies$.pipe(
			map((rows) => options(rows.map(({ isoCode, currency }) => ({ isoCode, name: currency }))))
		),
		{ initialValue: [] }
	);

	/** Reads the lists once; both services keep what they read. */
	load(): void {
		this.countryService.find$.next(true);
		this.currencyService.find$.next(true);
	}
}
