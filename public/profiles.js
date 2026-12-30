const ttsProfiles = storage.data.profiles;
const allProfiles = Object.values(ttsProfiles);
const defaultFamily = "fish_drama3";
let modelInfo;
function itemProfile(item) {
  const key = [item?.family || defaultFamily, item?.variant]
    .filter(Boolean)
    .join(":");
  return ttsProfiles[key];
}
function currentProfile() {
  const active = modelInfo?.items?.find((i) => i.id === modelInfo.active);
  return itemProfile(active || modelInfo);
}
const family = () => currentProfile().family;
const usesCues = () => !!currentProfile().cues;
const usesReference = () => !!currentProfile().reference;
const canClone = (item) => !!itemProfile(item).reference;
const canDesign = (item) => !!itemProfile(item).design;
const localized = (value) => (Array.isArray(value) ? tr(...value) : value);

// Keep shared reference IDs at line.voice for the SQLite usage index.
function assignment(line, profile = currentProfile()) {
  return line.assignments?.[profile.key] || {};
}
function setAssignment(line, values, profile = currentProfile()) {
  line.assignments = {
    ...line.assignments,
    [profile.key]: { ...assignment(line, profile), ...values },
  };
}
function assigned(line, profile = currentProfile()) {
  if (profile.speakers)
    return (
      assignment(line, profile).speaker || Object.keys(profile.speakers)[0]
    );
  return profile.reference ? line.voice : "";
}
function instruction(line, profile = currentProfile()) {
  if (!profile.inlineDesign && !profile.style) return "";
  return assignment(line, profile).instruction ?? "";
}
function restoreLine(line, take) {
  const profile = itemProfile(take);
  if (!profile || (profile.reference && !profile.style)) return line;
  const restored = {
    text: line.text,
    voice: profile.reference ? line.voice : "",
  };
  setAssignment(
    restored,
    { speaker: line.voice, instruction: line.instruct },
    profile,
  );
  return restored;
}
function nextAssignments(lines) {
  const assignments = {};
  const previous = lines.at(-1),
    earlier = lines.at(-2);
  for (const p of allProfiles) {
    if (!p.speakers) continue;
    const saved = (line) => line && assignment(line, p).speaker;
    if (p.key !== currentProfile().key && !saved(previous) && !saved(earlier))
      continue;
    const first = Object.keys(p.speakers)[0];
    const alternate =
      assigned(previous, p) === first ? p.alternate || first : first;
    assignments[p.key] = { speaker: saved(earlier) || alternate };
  }
  return assignments;
}

function readSampling(values = {}, profile = currentProfile()) {
  const result = {};
  for (const [id, field] of Object.entries(profile.parameters))
    result[id] =
      values?.[id] ?? values?.[field.engineKey ?? id] ?? field.default;
  return result;
}
