import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { API_PREFIX } from '@gauzy/ui-core/common';

@Injectable({
	providedIn: 'root'
})
export class ExportAllService {
	constructor(private readonly http: HttpClient) {}

	downloadAllData() {
		return this.http.get(`${API_PREFIX}/download`, {
			responseType: 'blob'
		});
	}

	downloadExportTemplates() {
		return this.http.get(`${API_PREFIX}/export/template`, {
			responseType: 'blob'
		});
	}

	/** Every table the server exports, also the ones the Export page does not list. */
	downloadAllTables() {
		const data = JSON.stringify({});

		return this.http.get(`${API_PREFIX}/export`, {
			responseType: 'blob',
			params: { data }
		});
	}

	downloadSpecificTable(names: string[]) {
		const data = JSON.stringify({ entities: { names } });

		if (!names) return;

		return this.http.get(`${API_PREFIX}/export/filter`, {
			responseType: 'blob',
			params: { data }
		});
	}
}
