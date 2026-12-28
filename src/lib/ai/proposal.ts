import type { RequirementDraftInput } from "../validation.ts";

export interface DraftFields {
  title: string;
  description: string;
  deliverable: string;
  tagsText: string;
  requirements: RequirementDraftInput[];
}

// Preserve the author's exact strings, ordering, priorities and requirement details
// by default; callers may explicitly opt in to replacing description after review.
export function mergeSuggestion(
  current: DraftFields,
  generated: Omit<DraftFields, "tagsText"> & { tags: string[] },
  options?: { replaceDescription?: boolean },
) {
  const key = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  const seen = new Set(current.requirements.map(item => key(item.title)));
  const requirements = [...current.requirements];
  for (const item of generated.requirements) {
    if (requirements.length >= 50) break;
    if (!seen.has(key(item.title))) {
      seen.add(key(item.title));
      requirements.push(item);
    }
  }
  const useGeneratedDescription =
    !current.description.trim() ||
    (Boolean(options?.replaceDescription) && generated.description.trim().length >= 10);
  return {
    title: current.title.trim() ? current.title : generated.title,
    description: useGeneratedDescription ? generated.description : current.description,
    deliverable: current.deliverable.trim() ? current.deliverable : generated.deliverable,
    tagsText: current.tagsText.trim() ? current.tagsText : generated.tags.join(", "),
    requirements,
  };
}
