/** @jest-environment node */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CompanyAnswer } from './CompanyConsultation';
import { readConsultation } from './CompanyConsultationStream';

const t = (_key: string, fallback: string) => fallback;

describe('Company SI evidence', () => {
	it('accepts only a complete transient stream bound to this request', async () => {
		const data = { answer: 'Approved answer', evidence: [{ source: 'gauzy', recordId: 'item', observedAt: 100 }] };
		const event = { id: 'one', type: 'data-consultation', transient: true, data };
		const part = 'data: ' + JSON.stringify(event) + '\n\n';
		const end = 'data: [DONE]\n\n';
		const read = (text: string, id = 'one') =>
			readConsultation(
				new Response(text, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }),
				id
			);
		expect(await read(part + end)).toEqual(data);
		await expect(read(part + end, 'other')).rejects.toThrow();
		for (const invalid of [
			part,
			part + part + end,
			part + end + part,
			part.replace('true', 'false') + end,
			part.replace('data-consultation', 'tool-invocation') + end,
			part.replace('gauzy', '<img>') + end,
			'x'.repeat(98305)
		]) {
			await expect(read(invalid)).rejects.toThrow();
		}
	});
	it('escapes the answer and renders only structured record references', () => {
		const html = renderToStaticMarkup(
			createElement(CompanyAnswer, {
				t,
				result: {
					answer: '<img src=x> [fake](https://other.invalid)',
					evidence: [{ source: 'catalog', recordId: 'item1', observedAt: 1000 }]
				}
			})
		);
		expect(html).not.toContain('<img');
		expect(html).not.toContain('<a ');
		expect(html).toContain('<bdi>item1</bdi>');
		expect(html.match(/<li>/g)).toHaveLength(1);
	});
	it('names missing evidence without a fabricated answer', () => {
		const html = renderToStaticMarkup(createElement(CompanyAnswer, { t, result: { answer: null, evidence: [] } }));
		expect(html).toContain('No approved evidence found');
		expect(html).not.toContain('<li>');
	});
});
