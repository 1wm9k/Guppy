import { validValue } from "./validation.mjs";
import { readFileSync, readdirSync } from "node:fs";
import parameters from "./parameters.json" with { type: "json" };
import { adapters } from "./adapters/index.mjs";

const dir = new URL("./profiles/", import.meta.url);
const definitions = readdirSync(dir)
  .sort()
  .filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(new URL(name, dir), "utf8")));
export const families = Object.fromEntries(
  definitions.map((p) => [p.family, p.name]),
);
export const languages = Object.fromEntries(
  definitions.map((p) => [p.family, p.languages]),
);
export const profiles = {};
const speakerIds = new Set();
if (Object.keys(families).length !== definitions.length)
  throw Error("Duplicate TTS family");

for (const { variants, ...base } of definitions) {
  for (const [variant, overrides] of Object.entries(variants ?? { "": {} })) {
    const key = [base.family, variant].filter(Boolean).join(":");
    const p = { ...base, ...overrides, variant, key };
    if (
      !/^[a-z0-9_]+$/.test(p.family) ||
      !p.name ||
      !Array.isArray(p.languages) ||
      !/^[a-zA-Z0-9._-]*$/.test(variant) ||
      Object.hasOwn(profiles, key) ||
      !Object.hasOwn(adapters, p.adapter)
    )
      throw Error("Invalid TTS profile " + key);
    p.parameters = Object.fromEntries(
      Object.entries(p.parameters).map(([id, values]) => {
        const field = { ...parameters[id], ...values };
        if (field.choices === "supported") {
          field.choices = p.languages;
          field.languageNames = true;
        }
        if (field.choices === "languages") {
          field.choices = ["auto", ...p.languages];
          field.languageNames = true;
        }
        if (
          !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(id) ||
          !field.label ||
          !validValue(field, field.default) ||
          (["integer", "number"].includes(field.type) && !(field.step > 0))
        )
          throw Error("Invalid TTS parameter " + key + "/" + id);
        return [id, field];
      }),
    );
    if (
      [p.defaultSpeaker, p.alternate].some(
        (id) => id && !Object.hasOwn(p.speakers || {}, id),
      ) ||
      (p.adapter === "builtin" && !Object.keys(p.speakers || {}).length) ||
      (p.adapter === "reference" && (!p.reference || !p.perLine)) ||
      (p.adapter === "design" && (!p.inlineDesign || !p.perLine)) ||
      (p.style && !p.perLine) ||
      (p.adapter === "fish" && !p.referenceKey)
    )
      throw Error("Inconsistent TTS adapter settings " + key);
    for (const id of Object.keys(p.speakers ?? {})) {
      // Existing favorites, previews and takes use unqualified speaker IDs.
      if (!/^[a-zA-Z0-9_-]+$/.test(id) || speakerIds.has(id))
        throw Error("Invalid speaker " + id);
      speakerIds.add(id);
    }
    profiles[key] = p;
  }
}

export function profileFor({ family, variant }) {
  const key = [family, variant].filter(Boolean).join(":");
  if (!Object.hasOwn(profiles, key))
    throw Error("Unsupported TTS profile " + key);
  return profiles[key];
}

export function detectVariant(family, metadata) {
  const definition = definitions.find((p) => p.family === family);
  if (!definition?.variants) return;
  if (definition.detector === "qwen") {
    const config = metadata.toString("latin1");
    const size = config.match(/"tts_model_size"\s*:\s*"(0b6|1b7)"/)?.[1];
    const type = config.match(
      /"tts_model_type"\s*:\s*"(base|custom_voice|voice_design)"/,
    )?.[1];
    const label = {
      base: "Base",
      custom_voice: "CustomVoice",
      voice_design: "VoiceDesign",
    }[type];
    const variant = size?.replace("b", ".") + "B-" + label;
    if (Object.hasOwn(definition.variants, variant)) return variant;
  }
  throw Error("Unsupported " + definition.name + " variant");
}
