// A checking model for this piece's explicit JSON Schema subset. No I/O.
const annotations = ['$schema', '$id', 'title', 'description'];
const keywords = {
  object: ['properties', 'required', 'additionalProperties'],
  array: ['items'],
  string: ['minLength', 'pattern', 'format'],
};
const own = (value, key) => Object.hasOwn(value, key);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function unsupported(path, detail) {
  throw new Error(`Unsupported schema at ${path}: ${detail}`);
}

function realDate(value) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}(?![\n]|[^\n])/u.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1];
}

function compile(schema, path) {
  if (!object(schema) || !own(keywords, schema.type)) unsupported(path, 'type');
  const allowed = [...annotations, 'type', ...keywords[schema.type]];
  for (const key of Object.keys(schema)) {
    if (!allowed.includes(key)) unsupported(path, key);
  }
  for (const key of annotations) {
    if (own(schema, key) && typeof schema[key] !== 'string') unsupported(path, key);
  }
  if (own(schema, '$schema') && schema.$schema !== 'https://json-schema.org/draft/2020-12/schema') {
    unsupported(path, '$schema');
  }

  let properties;
  let required;
  let item;
  let pattern;
  if (schema.type === 'object') {
    if (!object(schema.properties) || schema.additionalProperties !== false) {
      unsupported(path, 'objects require properties and additionalProperties: false');
    }
    required = own(schema, 'required') ? schema.required : [];
    if (!Array.isArray(required) || new Set(required).size !== required.length
        || required.some((key) => typeof key !== 'string' || !own(schema.properties, key))) {
      unsupported(path, 'required');
    }
    properties = Object.fromEntries(Object.entries(schema.properties)
      .map(([key, child]) => [key, compile(child, `${path}.properties.${key}`)]));
  } else if (schema.type === 'array') {
    item = compile(schema.items, `${path}.items`);
  } else {
    if (own(schema, 'minLength') && (!Number.isInteger(schema.minLength) || schema.minLength < 0)) {
      unsupported(path, 'minLength');
    }
    if (own(schema, 'format') && schema.format !== 'date') unsupported(path, 'format');
    if (own(schema, 'pattern')) {
      if (typeof schema.pattern !== 'string') unsupported(path, 'pattern');
      try { pattern = new RegExp(schema.pattern, 'u'); }
      catch { unsupported(path, 'pattern'); }
    }
  }

  return (value, instancePath, errors) => {
    const fail = (keyword, childPath = instancePath) => errors.push({ path: childPath, keyword });
    const correctType = schema.type === 'object' ? object(value)
      : schema.type === 'array' ? Array.isArray(value) : typeof value === 'string';
    if (!correctType) { fail('type'); return; }
    if (schema.type === 'object') {
      for (const key of required) {
        if (!own(value, key)) fail('required', `${instancePath}.${key}`);
      }
      for (const key of Object.keys(value)) {
        const childPath = `${instancePath}.${key}`;
        if (!own(properties, key)) fail('additionalProperties', childPath);
        else properties[key](value[key], childPath, errors);
      }
    } else if (schema.type === 'array') {
      value.forEach((entry, index) => item(entry, `${instancePath}[${index}]`, errors));
    } else {
      if (own(schema, 'minLength') && [...value].length < schema.minLength) fail('minLength');
      if (pattern && !pattern.test(value)) fail('pattern');
      if (schema.format === 'date' && !realDate(value)) fail('format');
    }
  };
}

export function checkMetadata(schema, value) {
  // Compile the whole schema first, including optional branches absent in value.
  const check = compile(schema, '$');
  const errors = [];
  check(value, '$', errors);
  return { valid: errors.length === 0, errors };
}
