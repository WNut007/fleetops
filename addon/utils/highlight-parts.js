const escape = (word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Split `text` into plain and matched parts for every word of `query` (case-insensitive, Thai and English), so a
 * template can wrap the matches in <mark> without building HTML: [{ text, hit }].
 */
export default function highlightParts(text, query) {
    const value = String(text ?? '');
    const words = String(query ?? '')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map(escape);
    if (!value) return [];
    if (!words.length) return [{ text: value, hit: false }];

    const source = `(${words.join('|')})`;
    const isHit = new RegExp(`^${source}$`, 'iu');
    return value
        .split(new RegExp(source, 'giu'))
        .filter((part) => part !== '')
        .map((part) => ({ text: part, hit: isHit.test(part) }));
}
