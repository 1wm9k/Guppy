const ttsProfiles = storage.data.profiles;
const allProfiles = Object.values(ttsProfiles).filter(p => (p.task||"tts") === "tts");
let lastTtsProfileKey = "fish_drama3";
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
  const selected = itemProfile(active || modelInfo);
  if (selected && (selected.task||"tts") === "tts") lastTtsProfileKey = selected.key;
  return ttsProfiles[lastTtsProfileKey] || ttsProfiles[defaultFamily];
}
const taskOf = item => itemProfile(item)?.workspaceTask || itemProfile(item)?.task || "tts";
const activeModelTask = () => {const item=modelInfo?.items?.find(i=>i.id===modelInfo.active)||modelInfo;return itemProfile(item)?.workspaceTask || modelInfo?.task || taskOf(item);};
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
  if (profile.speakers) {
    const speaker = assignment(line, profile).speaker;
    if (Object.hasOwn(profile.speakers, speaker)) return speaker;
    if (profile.adapter === "hybrid" && line.voice) return line.voice;
    return profile.defaultSpeaker || Object.keys(profile.speakers)[0];
  }
  return profile.reference ? line.voice : "";
}
function instruction(line, profile = currentProfile()) {
  if (!profile.inlineDesign && !profile.style) return "";
  return assignment(line, profile).instruction ?? "";
}
function restoreLine(line, take) {
  const profile = itemProfile(take);
  if (!profile) return line;
  if (profile.adapter === "hybrid") {
    if (!Object.hasOwn(profile.speakers, line.voice)) return line;
    const restored = { text: line.text, voice: "" };
    setAssignment(restored, { speaker: line.voice }, profile);
    return restored;
  }
  if (profile.reference && !profile.style) return line;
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
    if (p.adapter === "hybrid") {
      const prior = assigned(earlier || previous, p);
      // The alternating pattern is the *effective* voice, not the raw
      // recording ID retained on a line that currently uses a stock voice.
      if (earlier || !Object.hasOwn(p.speakers, prior)) {
        assignments[p.key] = { speaker: Object.hasOwn(p.speakers, prior) ? prior : "" };
        continue;
      }
    }
    const first = p.defaultSpeaker || Object.keys(p.speakers)[0];
    const alternate =
      assigned(previous, p) === first ? p.alternate || first : first;
    assignments[p.key] = { speaker: saved(earlier) || alternate };
  }
  return assignments;
}

// Qwen true means speaker-only, while VoxCPM2 true means Ultimate Clone.
// Keep these opposite native booleans model-scoped, but share the UX concept.
const cloneModeKey = (p = currentProfile()) => p?.cloneModeKey;
const cloneModeEnabled = (p = currentProfile(), values = sampling) =>
  !!cloneModeKey(p) && values?.[cloneModeKey(p)] === true;
const wavOnly = (p = currentProfile(), values = sampling) =>
  !!cloneModeKey(p) && (p.ultimateClone ? !cloneModeEnabled(p, values) : cloneModeEnabled(p, values));
const cloneModeValueForWav = (p, only) => p.ultimateClone ? !only : only;

function readSampling(values = {}, profile = currentProfile()) {
  const result = {};
  for (const [id, field] of Object.entries(profile.parameters)) {
    const value=values?.[id] ?? values?.[field.engineKey ?? id] ?? field.default;
    // Older/malformed saved settings retain the native legacy default.
    result[id] = id === cloneModeKey(profile) ? value === true : value;
  }
  return result;
}
