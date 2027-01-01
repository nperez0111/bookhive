/**
 * Convert HTML string to plain text, handling common tags and entities.
 */
export function parseHtmlToText(html: string): string {
  if (!html || typeof html !== "string") return "";

  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(?:blockquote|p|div|li)\s*>/gi, "\n")
    .replace(/<\/?[a-z][^<>]*>/gi, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n\s*\n\s*\n/g, "\n\n")
    .trim();
}

// Older imports and saved matching queues can still contain Goodreads markup.
// Leave typed text (including comparisons and literal entities) alone.
export function reviewText(review: string): string {
  if (!/<br\s*\/?>|<\/(?:p|div|li|blockquote|strong|em|i|b|u|a|spoiler)>/i.test(review))
    return review;
  return parseHtmlToText(review) || review;
}
