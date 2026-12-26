import type { JsonObject } from "./types.js";

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && isFinite(value);
}

export function isIntegerNumber(value: unknown): value is number {
  return typeof value === "number" && isFinite(value) && Math.floor(value) === value;
}

export function truncNumber(value: number): number {
  return value < 0 ? Math.ceil(value) : Math.floor(value);
}

export function contains<T>(items: readonly T[], target: T): boolean {
  return items.indexOf(target) !== -1;
}

export function findItem<T>(items: readonly T[], predicate: (item: T, index: number) => boolean): T | undefined {
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index] as T;
    if (predicate(item, index)) return item;
  }
  return undefined;
}

export function mergeObjects(base: JsonObject, extra: JsonObject): JsonObject {
  const result: JsonObject = {};
  const baseKeys = Object.keys(base);
  for (let index = 0; index < baseKeys.length; index += 1) {
    const key = baseKeys[index] as string;
    const value = base[key];
    if (value !== undefined) result[key] = value;
  }
  const extraKeys = Object.keys(extra);
  for (let index = 0; index < extraKeys.length; index += 1) {
    const key = extraKeys[index] as string;
    const value = extra[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}
