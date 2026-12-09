/**
 * The value sets the item master tables store. They carry the values of the item master contracts, so a
 * column written here reads the same once those contracts are the shared declaration.
 */

export enum ItemBarcodeType {
	EAN_13 = 'EAN_13',
	EAN_8 = 'EAN_8',
	UPC_A = 'UPC_A',
	GTIN_14 = 'GTIN_14',
	ISBN = 'ISBN',
	ISSN = 'ISSN',
	CODE_128 = 'CODE_128',
	CODE_39 = 'CODE_39',
	QR = 'QR',
	/** No check digit: what a barcode written through the existing variant forms is stored as. */
	INTERNAL = 'INTERNAL'
}

export enum ItemAttributeKind {
	/** A list of values; the values a variant has are its options. */
	LIST = 'LIST',
	RANGE = 'RANGE',
	TEXT = 'TEXT'
}

export enum ItemBundleKind {
	/** Sold as one line; stock and delivery work on its component lines. */
	BUNDLE = 'BUNDLE',
	/** A stock item assembled from its components and taken apart again by stock documents. */
	KIT = 'KIT'
}

/** Who holds a default value besides the item itself and the organization. */
export enum ItemDefaultOwnerType {
	BRAND = 'BRAND',
	GROUP = 'GROUP'
}

export enum ItemDefaultField {
	STOCK_LOCATION = 'STOCK_LOCATION',
	SUPPLIER = 'SUPPLIER',
	SALES_UNIT = 'SALES_UNIT',
	PURCHASE_UNIT = 'PURCHASE_UNIT',
	TAX_CATEGORY = 'TAX_CATEGORY',
	MIN_ORDER_QUANTITY = 'MIN_ORDER_QUANTITY',
	ORDER_MULTIPLE = 'ORDER_MULTIPLE',
	LEAD_TIME = 'LEAD_TIME'
}
