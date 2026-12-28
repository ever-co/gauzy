import { DocsPermanentError } from '../errors';
import { createNestedGraphicsPdf, createPackedPagePdf } from './__fixtures__';
import { PdfRasterizerService } from './pdf-rasterizer.service';

jest.setTimeout(300_000);

function canResolve(id: string): boolean {
	try {
		require.resolve(id);
		return true;
	} catch {
		return false;
	}
}

// The canvas is an optional dependency, as in the rasterizer's other specs.
const describeWithCanvas = canResolve('pdf-parse') && canResolve('@napi-rs/canvas') ? describe : describe.skip;

describeWithCanvas('PdfRasterizerService: a page whose graphics contain themselves many times over', () => {
	const service = new PdfRasterizerService();

	it('stops when the time is up and gives the process its turns meanwhile', async () => {
		await service.renderPages(createNestedGraphicsPdf(1), 1);
		let turns = 0;
		const timer = setInterval(() => turns++, 10);

		const drawing = service.renderPages(createNestedGraphicsPdf(7), 1, 1_000).finally(() => clearInterval(timer));

		await expect(drawing).rejects.toThrow(DocsPermanentError);
		expect(turns).toBeGreaterThan(0);
	});

	it('gives the process its turns while it draws a page that unpacks to a thousand times its size', async () => {
		await service.renderPages(createNestedGraphicsPdf(1), 1);
		let turns = 0;
		const timer = setInterval(() => turns++, 10);

		const result = await service
			.renderPages(createPackedPagePdf(64, 'hello there', ' '), 2)
			.finally(() => clearInterval(timer));

		expect(result?.pages).toHaveLength(2);
		expect(turns).toBeGreaterThan(20);
	});

	it('CONTROL: draws such a page whole when there is time', async () => {
		const result = await service.renderPages(createNestedGraphicsPdf(3), 1);

		expect(result?.pageCount).toBe(1);
		expect(result?.pages[0].length).toBeGreaterThan(1_000);
	});
});
