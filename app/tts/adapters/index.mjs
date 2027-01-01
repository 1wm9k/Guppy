import { transcript } from "../validation.mjs";
import { fish } from "./fish.mjs";

function builtin({ profile, lines, clean }) {
  const first = lines[0],voice=profile.speakers[first.voice].voiceId ?? first.voice;
  return {
    input: lines.map((l) => clean(l.text)).join("\n"),
    ...(profile.voiceField==="voice"?{voice}:{}),
    options: {
      ...(profile.voiceField==="voice"?{}:{voice_id:voice}),
      ...(profile.style ? { instruct: first.instruct } : {}),
    },
  };
}

function reference({ profile, lines: [line], resolve, description, embeddingOnly = false }) {
  if (!line.voice)
    return {
      input: line.text,
      options: description ? { instruct: description } : {},
    };
  const ref = resolve(line.voice);
  return {
    input: line.text,
    voice_ref: ref.path,
    ...(embeddingOnly || profile.transcript === false || (profile.transcriptOptional && !ref.text?.trim())
      ? {} : { reference_text: transcript(ref) }),
    options: {},
  };
}

function design({ lines: [line], description }) {
  return {
    input: line.text,
    options: { instruct: description || line.instruct },
  };
}

function voxcpm({ lines: [line], description, resolve, ultimateClone = false }) {
  const style = description || line.instruct;
  const req = {
    input: style ? "(" + style + ")" + line.text : line.text,
    options: {},
  };
  if (line.voice) {
    if (ultimateClone && style)
      throw Error("Ultimate Clone: remove style from reference lines or select WAV only");
    const ref = resolve(line.voice);
    req.voice_ref = ref.path;
    if (ultimateClone) {
      req.reference_text = transcript(ref);
      req.options.ultimate_clone = true;
    }
    // Ordinary reference-only cloning uses WAV and optional style. The
    // legacy transcript was ignored natively without a continuation flag.
  }
  return req;
}
function cosy({ lines: [line], resolve, crossLingual = false }) {
  const ref = resolve(line.voice);
  return {
    input: line.text,
    voice_ref: ref.path,
    // Existing per-line style is a different native prompt template. It
    // remains independent of the selected ordinary clone mode. Cross-lingual
    // deliberately omits stored words; never infer it from missing text.
    ...(line.instruct
      ? { options: { template_name: "instruct", instruct: line.instruct } }
      : crossLingual
        ? { options: { template_name: "cross_lingual" } }
        : { reference_text: transcript(ref), options: { template_name: "zero_shot" } }),
  };
}
function plain({ lines: [line] }) {
  return { input: line.text, options: {} };
}

function hybrid(args) {
  return Object.hasOwn(args.profile.speakers, args.lines[0].voice)
    ? builtin(args) : reference(args);
}

export const adapters = { voxcpm, cosy, fish, builtin, reference, design, plain, hybrid };
