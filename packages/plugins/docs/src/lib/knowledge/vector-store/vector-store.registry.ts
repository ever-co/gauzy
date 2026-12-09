import { getDocsConfig } from '../../docs.config';
import { DocumentVectorStoreRegistry } from '@gauzy/core';

// The plugin's `GAUZY_DOCS_VECTOR_STORE`, read on every resolution as before the pin became an option.
DocumentVectorStoreRegistry.configure({ pinnedStoreId: () => getDocsConfig().vectorStore });

/**
 * The registry moved into the core knowledge-embedding seam; this path keeps every existing import, and loading it
 * hands the registry the plugin's pin before any store registers.
 */
export { DocumentVectorStoreRegistry };
