const TAG_RE = /(?:^|\s)(#[\p{L}\p{N}_/-]+)/gu;

/**
 * Separates #tags from a task description for display only; the markdown is never changed.
 * A tag is a `#word` at the start or after whitespace. If removing the tags would leave
 * nothing, the description is returned unchanged with no tags.
 */
export function splitTags(description: string): { text: string; tags: string[] } {
  const found: string[] = [];
  const text = description
    .replace(TAG_RE, (_m, tag: string) => {
      found.push(tag);
      return " ";
    })
    .replace(/\s{2,}/g, " ")
    .trim();
  return text ? { text, tags: [...new Set(found)] } : { text: description, tags: [] };
}
