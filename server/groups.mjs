export const groups = ["zen", "goFree", "go", "openai"];
export function group(m) {
  const provider = m.providerID ?? "opencode";
  if (provider === "opencode") return "zen";
  if (provider === "openai") return "openai";
  if (provider === "opencode-go")
    return m.id?.endsWith("-free") ? "goFree" : "go";
}
export const isFree = (m) => ["zen", "goFree"].includes(group(m));
