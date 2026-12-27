import artwork from "./study-icons.webp";

const tiles = new Map<string, [number, string]>([
  ["text", [0, "Text"]],
  ["copied-text", [0, "Pasted text"]],
  ["pdf", [1, "PDF"]],
  ["website", [2, "Website"]],
  ["multiple-websites", [2, "Websites"]],
  ["tweet", [2, "Post"]],
  ["youtube", [3, "YouTube"]],
  ["video", [3, "Video"]],
  ["audio", [4, "Audio"]],
  ["doc", [5, "Document"]],
  ["image", [5, "Image"]],
  ["ebook", [6, "Book"]],
  ["audiobook", [7, "Audiobook"]],
  ["podcast", [8, "Podcast"]],
]);

/** One artwork sheet across Sources, cited passages and Studio. */
export function StudyIcon({ kind, decorative = false, className = "size-6" }: {
  kind: string;
  decorative?: boolean;
  className?: string;
}) {
  const [tile, label] = tiles.get(kind) ?? [5, "Document"];
  return (
    <span
      className={`inline-block shrink-0 ${className}`}
      aria-hidden={decorative || undefined}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      style={{
        backgroundImage: `url("${artwork}")`,
        backgroundSize: "300% 300%",
        backgroundPosition: `${(tile % 3) * 50}% ${Math.floor(tile / 3) * 50}%`,
        backgroundRepeat: "no-repeat",
      }}
    />
  );
}
