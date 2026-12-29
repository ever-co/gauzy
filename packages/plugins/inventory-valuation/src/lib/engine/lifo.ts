import { layerCosting } from './layer-costing';

/** Last in, first out: an outflow consumes the newest open layers. Offered only where the organization allows it. */
export const lifo = layerCosting((layers) => [...layers].reverse());
