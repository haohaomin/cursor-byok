// Keys the CloudCode v1internal Schema proto rejects with "Cannot find field"
const UNSUPPORTED_SCHEMA_KEYS: Record<string, true> = {
  "$schema": true,
  "$ref": true,
  "$defs": true,
  "definitions": true,
  "$comment": true,
  "examples": true,
  "unevaluatedProperties": true,
  "unevaluatedItems": true,
  "patternProperties": true,
  "propertyNames": true,
  "exclusiveMinimum": true,
  "exclusiveMaximum": true,
  "multipleOf": true,
  "dependencies": true,
  "dependentSchemas": true,
  "dependentRequired": true,
  "deprecated": true,
  "readOnly": true,
  "writeOnly": true,
  "x-mcp-header": true,
  "const": true,
  "default": true,
  "additionalProperties": true,
  "title": true,
  "format": true,
};

type Schema = Record<string, unknown>;

function isObject(value: unknown): value is Schema {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Cursor progress fields refer to siblings. MCP generators also use named definitions.
// Only inline one local reference per path, never fetch or recursively expand a graph.
function namedSchema(root: Schema | undefined, ref: unknown): Schema | undefined {
  if (!root || typeof ref !== "string") return;
  const match = /^#\/(properties|\$defs|definitions)\/([^/]+)$/.exec(ref);
  if (!match) return;
  const entries = root[match[1]];
  const name = match[2].replaceAll("~1", "/").replaceAll("~0", "~");
  if (!isObject(entries) || !Object.hasOwn(entries, name)) return;
  const target = entries[name];
  if (isObject(target)) return target;
}

function normalizeType(schema: Schema) {
  if (typeof schema.type === "string") {
    schema.type = schema.type.toUpperCase();
  } else if (Array.isArray(schema.type)) {
    const types = schema.type.map((t) => String(t).toUpperCase());
    const concrete = types.filter((t) => t !== "NULL");
    if (concrete.length === 1) {
      schema.type = concrete[0];
      if (types.includes("NULL") && (!Array.isArray(schema.enum) || schema.enum.includes(null))) {
        schema.nullable = true;
      }
    } else if (concrete.length === 0) {
      schema.type = "NULL";
    } else {
      delete schema.type;
      schema.anyOf ??= types.map((type) => ({ type }));
    }
  } else if (schema.properties) {
    schema.type = "OBJECT";
  }
  // Schema.enum is repeated string, including for integer choices.
  if (Array.isArray(schema.enum)) {
    const values = schema.enum.filter((value) => value !== null);
    if (values.length === 0 && schema.nullable) {
      schema.type = "NULL";
      delete schema.nullable;
      delete schema.enum;
    } else if (schema.type === "INTEGER" || schema.type === "STRING") {
      schema.enum = values.map(String);
    }
  }
}

function convert(value: unknown, root?: Schema): unknown {
  if (!isObject(value)) return value;
  const target = namedSchema(root, value.$ref);
  const source = target ? { ...target, ...value } : value;
  const scope = target ? undefined : root;
  const out: Schema = Object.create(null);
  for (const [key, child] of Object.entries(source)) {
    if (Object.hasOwn(UNSUPPORTED_SCHEMA_KEYS, key)) continue;
    if (key === "properties" && isObject(child)) {
      // These are parameter names even when named "title", "type" or "$ref".
      out[key] = Object.fromEntries(
        Object.entries(child).map(([name, schema]) => [name, convert(schema, scope)]),
      );
    } else if (key === "items") {
      out[key] = convert(child, scope);
    } else if (["anyOf", "oneOf", "allOf"].includes(key) && Array.isArray(child)) {
      out[key] = child.map((schema) => convert(schema, scope));
    } else {
      out[key] = child;
    }
  }
  normalizeType(out);
  return out;
}

export function sanitizeSchema(value: unknown): unknown {
  if (!isObject(value)) return { type: "OBJECT", properties: {} };
  const clean = convert(value, value) as Schema;
  if (!clean.type) clean.type = "OBJECT";
  return clean;
}
