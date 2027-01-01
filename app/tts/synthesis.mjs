import { profileFor } from "./registry.mjs";
import { required, samplingFor, cloneModeValue } from "./validation.mjs";
import { adapters } from "./adapters/index.mjs";

function clean(text, tags) {
  return required(
    required(text)
      .replace(/\[[^\[\]\n]*\]/g, (raw) =>
        tags && Object.hasOwn(tags, raw.slice(1, -1)) ? raw : " ",
      )
      .replace(/[ \t]+/g, " ")
      .replace(/ +([.,!?…;:])/g, "$1"),
  );
}

// Pure planning step shared by dialogue, design, clone previews and benchmarks.
export function prepare(model, body, resolve) {
  const profile = profileFor(model);
  if (body.description && !profile.design)
    throw Error("Voice design unavailable");
  const description = body.description ? required(body.description, 500) : "";
  if (
    !Array.isArray(body.lines) ||
    !body.lines.length ||
    body.lines.length > 80
  )
    throw Error("Проверьте реплики");
  const lines = body.lines.map((l) => {
    let voice =
      profile.inlineDesign || profile.adapter === "plain" ? "" : l.voice || "";
    if (typeof voice !== "string") throw Error("Invalid speaker");
    if (profile.speakers && !Object.hasOwn(profile.speakers, voice) &&
      !(profile.adapter === "hybrid" && voice)) {
      if (!profile.defaultSpeaker)
        throw Error("Select a " + profile.name + " speaker");
      voice = profile.defaultSpeaker;
    }
    if (profile.reference === "required" && !voice)
      throw Error(profile.name + " requires a reference");
    const line = {
      voice,
      text:
        (profile.cues && !profile.tags) || profile.stripAtRequest
          ? required(l.text)
          : clean(l.text, profile.tags),
    };
    if (profile.style || profile.inlineDesign)
      line.instruct = String(l.instruct || "")
        .trim()
        .slice(0, 500);
    return line;
  });
  const keys = new Set(lines.map((l) => l.voice));
  if (keys.size > 16) throw Error("Максимум 16 голосов");
  if (!profile.perLine && keys.size > 1 && keys.has(""))
    throw Error("Для диалога с референсами выберите голос в каждой реплике");
  const singlePass = !!profile.singlePass && body.singlePass === true;
  const turns = [];
  for (const line of lines) {
    if (
      !turns.length ||
      profile.perLine ||
      (!singlePass && turns.at(-1)[0].voice !== line.voice)
    )
      turns.push([]);
    turns.at(-1).push(line);
  }
  const cloneMode = cloneModeValue(profile, body.sampling);
  const sampling = samplingFor(profile, body.sampling ?? {});
  // Preserve the defaults in saved settings; omit unset optional engine fields.
  const submittedSampling = { ...sampling };
  // Store Ultimate Clone per take, but the adapter sends the native flag
  // only on actual references. Text-only/voice-design lines must not get it.
  if (profile.ultimateClone) delete submittedSampling.ultimate_clone;
  // Cosy's cross_lingual is a stored Guppy choice, not a native option.
  // Only the adapter chooses the native template for each reference line.
  if (profile.cosyCrossClone) delete submittedSampling.cross_lingual;
  for (const [id, field] of Object.entries(profile.parameters)) {
    const key = field.engineKey || id;
    if (field.omitWhenEmpty && submittedSampling[key] === "") delete submittedSampling[key];
  }
  const requests = turns.map((lines) => {
    const req = adapters[profile.adapter]({
      profile,
      lines,
      description,
      resolve,
      clean,
      embeddingOnly: !!profile.xVectorClone && cloneMode,
      ultimateClone: !!profile.ultimateClone && cloneMode,
      crossLingual: !!profile.cosyCrossClone && cloneMode,
    });
    if (profile.samplingInOptions) Object.assign(req.options, submittedSampling);
    else Object.assign(req, submittedSampling);
    return req;
  });
  return { description, lines, singlePass, sampling, requests };
}
