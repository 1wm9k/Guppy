export function required(x, max = 4000) {
  if (typeof x !== "string" || !x.trim() || x.length > max)
    throw Error("Проверьте текст и длину полей");
  return x.trim();
}

export function validValue(field, value) {
  switch (field.type) {
    case "select":
      return Array.isArray(field.choices) && field.choices.includes(value);
    case "boolean":
      return typeof value === "boolean";
    case "text":
      return typeof value === "string" && value.length <= field.maxLength;
    case "integer":
    case "number":
      return (
        Number.isFinite(value) &&
        value >= field.min &&
        value <= field.max &&
        (field.type !== "integer" || Number.isInteger(value))
      );
    default:
      return false;
  }
}

export function samplingFor(profile, values = {}) {
  const sampling = {};
  for (const [id, field] of Object.entries(profile.parameters)) {
    const { min, max, engineKey = id } = field;
    // Projects store UI keys, previous takes store engine keys.
    const value = values[id] ?? values[engineKey] ?? field.default;
    if (!validValue(field, value))
      throw Error(
        min == null
          ? "Unsupported " + id
          : engineKey + " ∈ [" + min + ", " + max + "]",
      );
    sampling[engineKey] = value;
  }
  return sampling;
}
