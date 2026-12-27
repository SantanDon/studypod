// A numbered reference can start a wrapped line of prose ("part I openly…").
// Accept bare headings, explicit separators and titles beginning with a capital.
const numbered = /^(?:chapter|book|part|volume)[ \t]+(?:\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\b(.*)$/iu;
function heading(line: string) {
  if (/^(?:#{1,4}[ \t]+|(?:prologue|epilogue|foreword|preface)$)/iu.test(line)) return true;
  const suffix = numbered.exec(line)?.[1];
  return suffix !== undefined && /^(?:[.!:]?$|[ \t]*[:—–-]|\.?[ \t]+[\p{Lu}\p{N}“‘"'])/u.test(suffix);
}

// Each WAV can be produced independently. Never discard a preface or a long paragraph.
export function bookSections(input: string, limit: number) {
  const sections: { label: string; text: string; heading?: string }[] = [];
  if (!Number.isInteger(limit) || limit < 2) throw new RangeError("Invalid section size.");
  const lines = input.replace(/\r\n?/gu, "\n").split("\n");
  const titles = lines.map(line => heading(line.trim()));
  // Labels alone carry editorial context; narration and boundaries stay intact.
  const roles: string[] = [];
  let role = "";
  const commentaryNumbers = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim().replace(/^#+\s*/u, "");
    const isolated = !lines[i - 1]?.trim() && !lines[i + 1]?.trim();
    if (isolated && /^(?:introduction(?: and analysis)?|analysis|commentary)[.!:]?$/iu.test(line)) role = "Commentary";
    if (isolated && /^(?:persons of the dialogue|dialogue)[.!:]?$/iu.test(line)) role = "Dialogue";
    if (isolated && /^(?:main text|text of the work)[.!:]?$/iu.test(line)) role = "Main text";
    const match = numbered.exec(line);
    if (match) {
      const number = line.slice(0, line.length - match[1].length).toUpperCase();
      if (role === "Commentary" && /^[.!:]?$/u.test(match[1]) && commentaryNumbers.has(number)) role = "Main text";
      if (role === "Commentary") commentaryNumbers.add(number);
    }
    roles.push(role);
  }
  const chapters: { text: string; role: string }[] = [];
  const isEntry = (j: number) => titles[j] && numbered.test(lines[j].trim());
  let start = 0;
  for (let i = 1; i < lines.length; i++) {
    if (!titles[i]) continue;
    // Adjacent numbered titles in a contents list are not separate recordings.
    if (isEntry(i) && (isEntry(i - 1) || isEntry(i + 1))) continue;
    chapters.push({ text: lines.slice(start, i).join("\n"), role: roles[start] });
    start = i;
  }
  chapters.push({ text: lines.slice(start).join("\n"), role: roles[start] });
  for (const chapter of chapters) {
    let rest = chapter.text.trim();
    const first = rest.slice(0, 90).split("\n")[0];
    const rawTitle = heading(first) ? first.replace(/^#+\s*/u, "") : "";
    const match = numbered.exec(rawTitle);
    const shortTitle = chapter.role === "Commentary" && match
      ? rawTitle.slice(0, rawTitle.length - match[1].length) : rawTitle;
    const title = shortTitle && chapter.role ? chapter.role + " — " + shortTitle : shortTitle;
    let part = 0;
    while (rest.length) {
      let end = rest.length;
      if (end > limit) {
        const window = rest.slice(0, limit + 1);
        const boundary = Array.from(window.matchAll(/[.!?…]["’”')\]]*(?=\s)|\n(?=\n)/gu)).pop();
        const sentence = boundary ? boundary.index! + boundary[0].length : 0;
        const word = window.search(/\s\S*$/u);
        end = sentence >= limit * 0.5 ? sentence : word > 0 ? word : limit;
        if (/[\uD800-\uDBFF]/u.test(rest[end - 1])) end--;
      }
      const text = rest.slice(0, end).trim();
      rest = rest.slice(end).trimStart();
      const label = title ? title + (part || rest ? " · " + (++part) : "") : text.slice(0, 58).replace(/\s+/gu, " ") + (text.length > 58 ? "…" : "");
      sections.push({ label, text, heading: title ? label : undefined });
    }
  }
  return sections;
}

// Speak chapter numbers as numbers. Keep the original text for display, search and citations.
export function narrationText(text: string) {
  return text.replace(/^[ \t]*(?:#{1,4}[ \t]+)?(?:book|part|chapter|volume)[ \t]+([IVXLCDM]+)(?=[.:—–-]|[ \t]*$)/gimu,
    (title: string, numeral: string) => {
      const roman = numeral.toUpperCase();
      if (!/^M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/u.test(roman)) return title;
      const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
      let number = 0;
      for (let i = 0; i < roman.length; ++i) {
        const value = values[roman[i]];
        number += value < (values[roman[i + 1]] || 0) ? -value : value;
      }
      return title.slice(0, -roman.length) + number;
    });
}
