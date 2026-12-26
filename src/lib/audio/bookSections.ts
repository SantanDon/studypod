// Each WAV can be produced independently. Never discard a preface or a long paragraph.
export function bookSections(input: string, limit: number) {
  const sections: { label: string; text: string }[] = [];
  const heading = /^(?:#{1,4}[ \t]+|(?:chapter|book|part|volume)[ \t]+(?:\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\b|(?:prologue|epilogue|foreword|preface)[ \t]*$)/iu;
  if (!Number.isInteger(limit) || limit < 2) throw new RangeError("Invalid section size.");
  const chapters = input.replace(/\r\n?/gu, "\n").split(new RegExp("\\n(?=[ \\t]*" + heading.source.slice(1) + ")", "imu"));
  for (const chapter of chapters) {
    let rest = chapter.trim();
    const first = rest.slice(0, 90).split("\n")[0];
    const title = heading.test(first) ? first.replace(/^#+\s*/u, "") : "";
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
      sections.push({ label, text });
    }
  }
  return sections;
}
