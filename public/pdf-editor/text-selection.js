const months = /^(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)$/iu;
const dateSeparator = /^[./–-]$/u;
const numericDate = /^(?:\d{1,2}([./–-])\d{1,2}\1\d{2,4}|\d{4}([./–-])\d{1,2}\2\d{1,2})$/u;
const letters = /^[\p{L}\p{M}]+$/u;

export function unionTextBounds(a, b) {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function wordsOnLine(line) {
  const words = [];
  for (const fragment of line.sort((a, b) => a.x - b.x)) {
    const previous = words.at(-1);
    const last = previous?.parts.at(-1);
    const gap = last ? fragment.x - last.advanceRight : Infinity;
    const size = Math.min(last?.size ?? fragment.size, fragment.size);
    const numericSeparator = last && (dateSeparator.test(last.text) && /^\d/u.test(fragment.text)
      || /\d$/u.test(last.text) && dateSeparator.test(fragment.text));
    const touching = last && last.item !== fragment.item && gap >= -size * .20
      && gap <= size * (numericSeparator ? .46 : .13);
    if (touching) {
      previous.text += fragment.text;
      previous.right = Math.max(previous.right, fragment.right);
      previous.parts.push(fragment);
    } else {
      words.push({ text: fragment.text, x: fragment.x, right: fragment.right, size: fragment.size, parts: [fragment] });
    }
  }
  return words;
}

function gapBetween(left, right) {
  return right.x - left.right;
}

function logicalWords(words, hit) {
  const hitIndex = words.findIndex(word => word.parts.some(part => part.hit));
  if (hitIndex < 0) return [];
  for (let start = Math.max(0, hitIndex - 3); start <= hitIndex; start++) {
    const [day, month, year, suffix] = words.slice(start);
    if (year && /^\d{1,2}$/u.test(day.text) && months.test(month.text) && /^\d{4}(?:г\.?)?$/iu.test(year.text)
      && gapBetween(day, month) <= day.size * .9 && gapBetween(month, year) <= day.size * .9) {
      const length = suffix && /^г\.?$/iu.test(suffix.text) && gapBetween(year, suffix) <= day.size * .9 ? 4 : 3;
      if (hitIndex < start + length) return words.slice(start, start + length);
    }
  }
  for (let start = Math.max(0, hitIndex - 4); start <= hitIndex; start++) {
    for (let end = Math.min(words.length, start + 5); end > Math.max(hitIndex, start); end--) {
      const group = words.slice(start, end);
      if (group.length > 1 && numericDate.test(group.map(word => word.text).join(''))
        && group.slice(1).every((word, i) => gapBetween(group[i], word) <= hit.size * .65)) return group;
    }
  }
  if (!hit || !letters.test(hit.text)) return [hit];
  let start = hitIndex;
  let end = hitIndex + 1;
  while (start > 0 && gapBetween(words[start - 1], words[start]) <= hit.size * .58) start--;
  while (end < words.length && gapBetween(words[end - 1], words[end]) <= hit.size * .58) end++;
  const phrase = words.slice(start, end);
  return phrase.length >= 2 && phrase.length <= 4 && phrase.every(word => letters.test(word.text))
    && phrase.map(word => word.text).join(' ').length <= 24 ? phrase : [hit];
}

export function selectTextFragments(fragments, area) {
  const lines = [];
  for (const fragment of [...fragments].sort((a, b) => a.baseline - b.baseline)) {
    const line = lines.at(-1);
    if (line && Math.abs(line[0].baseline - fragment.baseline) <= Math.max(1.5, fragment.size * .18)) line.push(fragment);
    else lines.push([fragment]);
  }
  const rows = [];
  const selected = [];
  for (const line of lines) {
    const words = wordsOnLine(line);
    const hit = words.find(word => word.parts.some(part => part.hit));
    const group = area ? words.filter(word => word.parts.some(part => part.centerX >= area.x && part.centerX <= area.x + area.w
      && part.centerY >= area.y && part.centerY <= area.y + area.h)) : logicalWords(words, hit);
    if (!group.length) continue;
    const parts = group.flatMap(word => word.parts);
    selected.push(...parts);
    const x = group[0].x;
    const compact = group.map(word => word.text).join('');
    rows.push({ text: numericDate.test(compact) ? compact : group.map(word => word.text).join(' '), x, baseline: parts[0].baseline,
      width: Math.max(2, Math.max(...group.map(word => word.right)) - x),
      words: group.map(word => ({ text: word.text, x: word.x, width: Math.max(2, word.right - word.x),
        baseline: word.parts[0].baseline })),
      covers: group.map(word => word.parts.map(part => part.raw).reduce(unionTextBounds)) });
  }
  if (!rows.length) return null;
  const taken = new Set(selected);
  const items = new Set(selected.map(fragment => fragment.item));
  return { rows, selected, raw: selected.map(fragment => fragment.raw).reduce(unionTextBounds),
    residual: fragments.filter(fragment => items.has(fragment.item) && !taken.has(fragment)) };
}
