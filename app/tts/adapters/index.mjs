import { fish } from "./fish.mjs";

function builtin({ profile, lines, clean }) {
  const first = lines[0];
  return {
    input: lines.map((l) => clean(l.text)).join("\n"),
    options: {
      voice_id: first.voice,
      ...(profile.style ? { instruct: first.instruct } : {}),
    },
  };
}

function reference({ profile, lines: [line], resolve, description }) {
  if (!line.voice)
    return {
      input: line.text,
      options: description ? { instruct: description } : {},
    };
  const ref = resolve(line.voice);
  return {
    input: line.text,
    voice_ref: ref.path,
    ...(profile.transcript === false ? {} : { reference_text: ref.text }),
    options: {},
  };
}

function design({ lines: [line], description }) {
  return {
    input: line.text,
    options: { instruct: description || line.instruct },
  };
}

function voxcpm({ lines: [line], description, resolve }) {
  const style = description || line.instruct;
  const req = {
    input: style ? "(" + style + ")" + line.text : line.text,
    options: {},
  };
  if (line.voice) {
    const ref = resolve(line.voice);
    req.voice_ref = ref.path;
    if (!style) req.reference_text = ref.text;
  }
  return req;
}
function cosy({ lines: [line], resolve }) {
  const ref = resolve(line.voice);
  return {
    input: line.text,
    voice_ref: ref.path,
    ...(line.instruct
      ? { options: { template_name: "instruct", instruct: line.instruct } }
      : { reference_text: ref.text, options: { template_name: "zero_shot" } }),
  };
}
export const adapters = { voxcpm, cosy, fish, builtin, reference, design };
