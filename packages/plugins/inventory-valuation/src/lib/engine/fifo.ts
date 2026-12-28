import { layerCosting } from './layer-costing';

/** First in, first out: an outflow consumes the oldest open layers by business time. */
export const fifo = layerCosting((layers) => layers);
