import type { DispatchContext, JsonObject } from "./types.js";

export interface OperationDefinition<T> {
  readonly name: string;
  readonly description: string;
  readonly argumentSchema: JsonObject;
  validator(input: JsonObject): T;
  executor(args: T, context: DispatchContext): unknown;
}

export interface RegisteredOperation {
  readonly name: string;
  readonly description: string;
  readonly argumentSchema: JsonObject;
  validator(input: JsonObject): unknown;
  executor(args: unknown, context: DispatchContext): unknown;
}

// Type erasure occurs only at the registration boundary; external arguments must pass through this definition's validator first.
export function defineOperation<T>(definition: OperationDefinition<T>): RegisteredOperation {
  return {
    name: definition.name,
    description: definition.description,
    argumentSchema: definition.argumentSchema,
    validator(input: JsonObject): unknown {
      return definition.validator(input);
    },
    executor(args: unknown, context: DispatchContext): unknown {
      return definition.executor(args as T, context);
    }
  };
}
