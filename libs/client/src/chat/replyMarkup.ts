export const inlineMarkup = /<(?:details|summary|kbd|sub)>/i;

export function formatCallout(lead: string) {
  const match = lead.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+|$)/);
  if (!match) return;
  const kind = match[1]!;
  return kind[0] + kind.slice(1).toLowerCase() + ": " + lead.slice(match[0].length);
}
