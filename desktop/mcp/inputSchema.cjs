// The MCP tool schemas use a deliberately small JSON Schema vocabulary.
// Compile once at server startup; validation never coerces or changes input.
const KEYWORDS = new Set([
  "type", "properties", "required", "additionalProperties", "items",
  "minimum", "maximum", "exclusiveMinimum", "minItems", "maxItems",
  "minProperties", "enum", "description", "pattern",
]);
const TYPES = new Set(["null", "boolean", "object", "array", "number", "integer", "string"]);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const record = (value) => object(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
// Only schema-owned property names enter diagnostic paths. User keys and array
// indices are represented by wildcards, including additionalProperties errors.
const propertyPath = (parent, key) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
  ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`;
const invalidSchema = (where, reason) => { throw new TypeError(`Invalid input schema at ${where}: ${reason}.`); };

function copyEnumValue(value, where, active = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (!Array.isArray(value) && !record(value)) invalidSchema(where, "enum values must be JSON values");
  if (active.has(value)) invalidSchema(where, "cyclic enum value");
  active.add(value);
  try {
    if (Array.isArray(value)) return Array.from(value, (item) => copyEnumValue(item, where, active));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyEnumValue(item, where, active)]));
  } finally {
    active.delete(value);
  }
}

function jsonEqual(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => jsonEqual(item, right[index]));
  }
  if (object(left) && object(right)) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => own(right, key) && jsonEqual(left[key], right[key]));
  }
  return false;
}

const matchesType = (value, type) => {
  switch (type) {
    case "null": return value === null;
    case "boolean": return typeof value === "boolean";
    case "object": return object(value);
    case "array": return Array.isArray(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value);
    case "string": return typeof value === "string";
    default: return false; // Unknown types are rejected during compilation.
  }
};

/**
 * Compile a supported tool input schema into validate(value) -> null | string.
 * Unsupported/malformed schema keywords throw at compile time rather than
 * silently weakening validation. Missing additionalProperties permits keys.
 */
function compileInputSchema(schema) {
  const active = new Set();
  function compile(node, where) {
    if (!record(node)) invalidSchema(where, "expected a schema object");
    if (active.has(node)) invalidSchema(where, "cyclic schema");
    active.add(node);
    try {
      for (const keyword of Object.keys(node)) {
        if (!KEYWORDS.has(keyword)) invalidSchema(where, `unsupported keyword ${JSON.stringify(keyword)}`);
      }
      if (own(node, "description") && typeof node.description !== "string") invalidSchema(where, "description must be a string");
      let types = null;
      if (own(node, "type")) {
        types = Array.isArray(node.type) ? [...node.type] : [node.type];
        if (!types.length || types.some((type) => !TYPES.has(type)) || new Set(types).size !== types.length) {
          invalidSchema(where, "type must name supported unique JSON types");
        }
      }
      const limits = {};
      for (const keyword of ["minimum", "maximum", "exclusiveMinimum"]) {
        if (!own(node, keyword)) continue;
        if (typeof node[keyword] !== "number" || !Number.isFinite(node[keyword])) invalidSchema(where, `${keyword} must be finite`);
        limits[keyword] = node[keyword];
      }
      for (const keyword of ["minItems", "maxItems", "minProperties"]) {
        if (!own(node, keyword)) continue;
        if (!Number.isInteger(node[keyword]) || node[keyword] < 0) invalidSchema(where, `${keyword} must be a nonnegative integer`);
        limits[keyword] = node[keyword];
      }
      let pattern = null;
      if (own(node, "pattern")) {
        if (typeof node.pattern !== "string") invalidSchema(where, "pattern must be a string");
        try { pattern = new RegExp(node.pattern); } catch { invalidSchema(where, "pattern must be a valid regular expression"); }
      }
      let enumeration = null;
      if (own(node, "enum")) {
        if (!Array.isArray(node.enum)) invalidSchema(where, "enum must be an array");
        enumeration = Array.from(node.enum, (value) => copyEnumValue(value, where));
      }
      const properties = new Map();
      if (own(node, "properties")) {
        if (!record(node.properties)) invalidSchema(where, "properties must be an object");
        for (const [key, child] of Object.entries(node.properties)) properties.set(key, compile(child, propertyPath(where, key)));
      }
      let required = [];
      if (own(node, "required")) {
        if (!Array.isArray(node.required) || Array.from(node.required).some((key) => typeof key !== "string") || new Set(node.required).size !== node.required.length) {
          invalidSchema(where, "required must contain unique property names");
        }
        required = [...node.required];
      }
      let additional = true;
      if (own(node, "additionalProperties")) {
        additional = typeof node.additionalProperties === "boolean" ? node.additionalProperties : compile(node.additionalProperties, `${where}.*`);
      }
      const items = own(node, "items") ? compile(node.items, `${where}[*]`) : null;
      return (value) => {
        if (types && !types.some((type) => matchesType(value, type))) return `${where} must be ${types.join(" or ")}.`;
        if (enumeration && !enumeration.some((candidate) => jsonEqual(value, candidate))) return `${where} must match an allowed enum value.`;
        if (pattern && typeof value === "string" && !pattern.test(value)) return `${where} must match ${node.pattern}.`;
        if (typeof value === "number") {
          if (!Number.isFinite(value)) return `${where} must be finite.`;
          if (own(limits, "minimum") && value < limits.minimum) return `${where} must be at least ${limits.minimum}.`;
          if (own(limits, "maximum") && value > limits.maximum) return `${where} must be at most ${limits.maximum}.`;
          if (own(limits, "exclusiveMinimum") && value <= limits.exclusiveMinimum) return `${where} must be greater than ${limits.exclusiveMinimum}.`;
        }
        if (Array.isArray(value)) {
          if (own(limits, "minItems") && value.length < limits.minItems) return `${where} must contain at least ${limits.minItems} items.`;
          if (own(limits, "maxItems") && value.length > limits.maxItems) return `${where} must contain at most ${limits.maxItems} items.`;
          if (items) for (const item of value) { const error = items(item); if (error !== null) return error; }
        } else if (object(value)) {
          const keys = Object.keys(value);
          if (own(limits, "minProperties") && keys.length < limits.minProperties) return `${where} must contain at least ${limits.minProperties} properties.`;
          for (const key of required) if (!own(value, key)) return `${propertyPath(where, key)} is required.`;
          for (const [key, validate] of properties) {
            if (!own(value, key)) continue;
            const error = validate(value[key]);
            if (error !== null) return error;
          }
          for (const key of keys) {
            if (properties.has(key)) continue;
            if (additional === false) return `${where}.* is not allowed.`;
            if (typeof additional === "function") { const error = additional(value[key]); if (error !== null) return error; }
          }
        }
        return null;
      };
    } finally {
      active.delete(node);
    }
  }
  return compile(schema, "arguments");
}

module.exports = { compileInputSchema };
