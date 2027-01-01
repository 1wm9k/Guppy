import { transcript } from "../validation.mjs";

export function fish({ profile, lines, description, resolve }) {
  const ids = [...new Set(lines.map((l) => l.voice).filter(Boolean))];
  const tag = (id) => (id ? "<|speaker:" + ids.indexOf(id) + "|> " : "");
  const input =
    (description ? "[" + description + "] " : "") +
    lines.map((l) => tag(l.voice) + l.text).join("\n");
  const refs = ids.map((id) => {
    const ref = resolve(id);
    return { text: tag(id) + transcript(ref), [profile.referenceKey]: ref.path };
  });
  return {
    input,
    options: refs.length ? { multi_reference_cond: JSON.stringify(refs) } : {},
  };
}
