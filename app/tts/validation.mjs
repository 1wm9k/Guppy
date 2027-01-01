export function transcript(ref) {
  if (typeof ref.text !== "string" || !ref.text.trim())
    throw Error("Добавьте расшифровку записи в библиотеке голосов");
  return ref.text;
}

// A missing mode preserves the legacy behavior: Qwen ICL, VoxCPM2
// reference-only, or CosyVoice3 zero-shot. Each model choice is explicit.
export function cloneModeValue(profile, values = {}) {
  if (!profile.cloneModeKey) return false;
  const mode = values?.[profile.cloneModeKey];
  if (mode !== undefined && typeof mode !== "boolean")
    throw Error("Invalid clone mode");
  return mode === true;
}
export function transcriptOptionalFor(profile, values = {}) {
  const mode = cloneModeValue(profile, values);
  return profile.ultimateClone ? !mode : profile.transcriptOptional || mode;
}

export function referenceInputText(profile, text, values = {}) {
  const optional = transcriptOptionalFor(profile, values);
  // In a model's WAV-only mode, whitespace-only input is
  // just an empty optional transcript. Preserve the existing strict rules for
  // all other modes and refuse non-text values or excessively long fields.
  if (optional && (text == null || text === "" ||
    (profile.cloneModeKey && typeof text === "string" && text.length <= 4000 && !text.trim())))
    return "";
  return required(text);
}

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
