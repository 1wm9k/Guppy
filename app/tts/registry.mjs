import { embeddedConfig } from "./gguf-config.mjs";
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
const speakerIds = new Map();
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
    if (p.speakersFrom !== undefined) {
      // Variants may share one voice library, not their synthesis controls.
      const source = variants && Object.hasOwn(variants, p.speakersFrom)
        ? variants[p.speakersFrom]
        : undefined;
      if (
        p.adapter !== "builtin" || p.speakers || source?.adapter !== "builtin" ||
        !source.speakers || source.speakersFrom !== undefined
      )
        throw Error("Invalid speaker source " + key);
      p.speakers = source.speakers;
      p.voiceGroup = source.voiceGroup;
    }
    if (p.speakers)
      p.speakerGroupKey = p.speakersFrom ? p.family + ":" + p.speakersFrom : key;
    if (p.transcript !== undefined &&
        (!["reference", "hybrid"].includes(p.adapter) || ![false, "optional"].includes(p.transcript)))
      throw Error("Invalid transcript policy " + key);
    p.transcriptOptional = p.transcript === false || p.transcript === "optional";
    // This native boolean is only available to the two Base checkpoints.
    if (p.xVectorClone !== undefined &&
      (p.xVectorClone !== true || p.family !== "qwen3_tts" ||
        !["0.6B-Base", "1.7B-Base"].includes(variant) ||
        p.adapter !== "reference" || p.reference !== "required" || p.transcriptOptional))
      throw Error("Invalid speaker-only clone policy " + key);
    // VoxCPM2's native ultimate mode is opt-in. The legacy reference-only
    // path ignored a reference transcript unless continuation was enabled.
    if (p.ultimateClone !== undefined &&
      (p.ultimateClone !== true || p.family !== "voxcpm2" || variant || p.xVectorClone ||
        p.adapter !== "voxcpm" || p.reference !== "optional" || p.transcriptOptional || !p.style))
      throw Error("Invalid ultimate clone policy " + key);
    // CosyVoice3 has three native templates. The UI stores a separate
    // opt-in boolean for cross-lingual, not a native boolean option. Existing
    // styled lines retain their independent instruct template.
    if(p.cosyCrossClone!==undefined &&
      (p.cosyCrossClone!==true||p.family!=="cosyvoice3"||variant||p.xVectorClone||p.ultimateClone||
       p.adapter!=="cosy"||p.reference!=="required"||p.transcriptOptional||!p.style))
      throw Error("Invalid cross-lingual clone policy " + key);
    p.cloneModeKey = p.xVectorClone ? "x_vector_only_mode" :
      p.ultimateClone ? "ultimate_clone" : p.cosyCrossClone ? "cross_lingual" : undefined;
    // Only the exact native Q8 Base canary is approved for the new task-SSE
    // transport. Do not infer this capability from a generic variant or spec.
    if ((p.streamTransport !== undefined || p.streamCatalogId !== undefined) &&
      (p.streamTransport !== "task_sse" || p.streaming !== true ||
        p.streamCatalogId !== "qwen3-tts-12hz-0.6b-base-q8_0" || p.family !== "qwen3_tts" || variant !== "0.6B-Base"))
      throw Error("Invalid task SSE streaming policy " + key);
    p.parameters = Object.fromEntries(
      Object.entries({ ...p.parameters, ...(p.cloneModeKey ? { [p.cloneModeKey]: {} } : {}) }).map(([id, values]) => {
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
          (field.omitWhenEmpty && field.type !== "select" && field.type !== "text") ||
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
      (["builtin", "hybrid"].includes(p.adapter) && !Object.keys(p.speakers || {}).length) ||
      (p.adapter === "hybrid" && (!p.defaultSpeaker || p.reference !== "optional" || !p.perLine)) ||
      (p.adapter === "reference" && (!p.reference || !p.perLine)) ||
      (p.voiceField !== undefined && (p.voiceField !== "voice" || !["builtin","hybrid"].includes(p.adapter))) ||
      (p.adapter === "plain" && (!p.perLine || p.reference || p.speakers || p.design)) ||
      (p.backend !== undefined && p.backend !== "cpu") ||
      (p.dependency !== undefined && p.dependency !== "espeak") ||
      (p.dependencyGroup !== undefined && (p.dependency!=="espeak" || p.dependencyGroup!=="kokoro")) ||
      (p.seedControl !== undefined && typeof p.seedControl!=="boolean") ||
      (p.adapter === "design" && (!p.inlineDesign || !p.perLine)) ||
      (p.style && !p.perLine) ||
      (p.adapter === "fish" && !p.referenceKey)
    )
      throw Error("Inconsistent TTS adapter settings " + key);
    for (const id of Object.keys(p.speakers ?? {})) {
      // Existing favorites, previews and takes use unqualified speaker IDs.
      if (
        !/^[a-zA-Z0-9_-]+$/.test(id) ||
        (speakerIds.has(id) && speakerIds.get(id) !== p.speakerGroupKey) ||
        (p.speakers[id].voiceId !== undefined &&
          !/^[a-zA-Z0-9_.-]+$/.test(p.speakers[id].voiceId))
      )
        throw Error("Invalid speaker " + id);
      speakerIds.set(id, p.speakerGroupKey);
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

export function detectVariant(family, metadata, artifact) {
  const definition = definitions.find((p) => p.family === family);
  if (!definition?.variants) return;
  // Some packages share identical embedded family capabilities but differ in
  // their actual language-specific tensors. Only a pinned artifact can select
  // such a variant; callers must verify its complete package before use.
  if (definition.detector === "pinned-artifact" && artifact?.pinnedArtifact===true &&
      artifact.family===family && Object.hasOwn(definition.variants,artifact.variant))return artifact.variant;
  if (definition.detector === "m5") {
    const type = embeddedConfig(metadata)?.variant;
    const key = type === "voice_clone" ? "VoiceClone" :
      type === "custom_voice" ? "CustomVoice" : undefined;
    if (key && Object.hasOwn(definition.variants, key)) return key;
  }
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
