import { DataSource } from 'typeorm';
import { PricingFeatureDatabase } from './pricing-feature-database';

describe('PricingFeatureDatabase.open', () => {
	afterEach(() => jest.restoreAllMocks());

	it('closes the database and rethrows the setup error when a table cannot be created', async () => {
		const setupError = new Error('CREATE TABLE refused');
		jest.spyOn(DataSource.prototype, 'query').mockRejectedValueOnce(setupError);
		const destroy = jest.spyOn(DataSource.prototype, 'destroy');

		await expect(PricingFeatureDatabase.open('sqlite')).rejects.toBe(setupError);

		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it('keeps the setup error when closing after it fails too', async () => {
		const setupError = new Error('CREATE TABLE refused');
		const realClose = PricingFeatureDatabase.prototype.close;
		jest.spyOn(DataSource.prototype, 'query').mockRejectedValueOnce(setupError);
		jest.spyOn(PricingFeatureDatabase.prototype, 'close').mockImplementationOnce(async function (
			this: PricingFeatureDatabase
		) {
			await realClose.call(this);
			throw new Error('database is locked');
		});

		await expect(PricingFeatureDatabase.open('sqlite')).rejects.toBe(setupError);
	});
});
