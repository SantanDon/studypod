export type Playlist = { files: File[]; key?: string; fingerprint?: string; index: number; seconds: number };

// One bookmark per notebook in this tab. No filenames, account IDs or file
// handles go into storage. Re-selecting the same files is always required.
export async function openPlaylist(files: File[], scope: string): Promise<Playlist> {
  const start = { files, index: 0, seconds: 0 };
  try {
    const metadata = files.map(f => [f.name, f.size, f.lastModified]);
    const digest = async (data: unknown) => {
      const bytes = new TextEncoder().encode(JSON.stringify(data));
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    };
    const key = "studypod:playlist:" + await digest(scope);
    const fingerprint = await digest([scope, metadata]);
    const entry = { ...start, key, fingerprint };
    const raw = sessionStorage.getItem(key);
    if (!raw) return entry;
    try {
      const saved = JSON.parse(raw);
      if (saved?.fingerprint === fingerprint && Number.isInteger(saved.index) &&
          saved.index >= 0 && saved.index < files.length &&
          Number.isFinite(saved.seconds) && saved.seconds >= 0) {
        return { ...entry, index: saved.index, seconds: saved.seconds };
      }
    } catch { /* Ignore corrupt bookmarks. */ }
    return entry;
  } catch {
    return start;
  }
}

// StudyPod exports "0001 - Title - Heading.wav" or "0001 - Title.wav".
// Loose selections must never inherit the identity of the open source.
export function playlistTitle(files: File[]) {
  if (!files.length) return "";
  const stems = files.map(file => file.name.replace(/\.wav$/i, "").replace(/^\d+ - /, ""));
  const first = stems[0];
  if (stems.every(name => name === first)) return first;
  const parts = first.split(" - ");
  while (parts.length > 1) {
    parts.pop();
    const stem = parts.join(" - ");
    if (stems.every(name => name === stem || name.startsWith(stem + " - "))) return stem;
  }
  return "";
}
