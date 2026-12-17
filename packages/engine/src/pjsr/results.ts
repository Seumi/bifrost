import { z } from "zod";

// Validate only fields that an application use case actually consumes. Keep
// additional PJSR diagnostics intact for the caller and the saved manifest.
export const imageDimensionsSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  isColor: z.boolean(),
  source: z.object({ viewId: z.string(), viewUniqueId: z.string(), historyPosition: z.number().int().nonnegative() }),
}).passthrough();

export const renderResultSchema = z.object({
  path: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  warnings: z.array(z.string()),
}).passthrough();

export const starMetricsResultSchema = z.object({
  brightestStars: z.array(z.object({
    x: z.number().finite(),
    y: z.number().finite(),
  }).passthrough()),
}).passthrough();

export const imageStatisticsResultSchema = z.object({
  viewId: z.string(),
  statistics: z.array(z.object({
    channel: z.number().int().nonnegative(),
    channelName: z.string(),
    mean: z.number().finite(),
    median: z.number().finite(),
    stdDev: z.number().finite(),
    min: z.number().finite(),
    max: z.number().finite(),
  }).passthrough()),
}).passthrough();
