// Run with Node 22.17+ and --experimental-strip-types. No provider or network.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { open, mkdir, mkdtemp, readdir, stat, statfs, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { bookSections, narrationText } from "../src/lib/audio/bookSections.ts";

// All book text, filenames and voice choices are data on stdin, never shell code.
const narrator = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false, $true)
$batch = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Speech
$reader = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
  if ($batch.voice) { $reader.SelectVoice($batch.voice) }
  Write-Output $reader.Voice.Name
  foreach ($entry in $batch.entries) {
    $file = [IO.Path]::Combine([Environment]::CurrentDirectory, $entry.file)
    $temporary = $file + '.partial'
    $out = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try {
      $reader.SetOutputToWaveStream($out)
      $reader.Speak([string]$entry.text)
      $reader.SetOutputToNull()
      if ($out.Length -le 44) { throw 'Empty audio' }
    } finally { $out.Dispose() }
    [IO.File]::Move($temporary, $file)
    Write-Output $entry.file
  }
} finally { $reader.Dispose() }
`;

function render(directory, voice, entries, signal) {
  return new Promise((done, reject) => {
    const processPath = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(processPath, ["-NoProfile", "-NonInteractive", "-Command", narrator], {
      cwd: directory, windowsHide: true, signal, stdio: ["pipe", "inherit", "inherit"],
    });
    let failure;
    child.on("error", error => { failure ??= error; });
    child.stdin.on("error", error => { failure ??= error; child.kill(); });
    // Settle only after close so cancellation also waits for sibling processes.
    child.on("close", code => code === 0 && !failure ? done() : reject(
      failure ?? new Error("Narrator stopped. Finished WAV files are still in " + directory)));
    child.stdin.end(JSON.stringify({ voice, entries }));
  });
}

async function run() {
  const [source, parent, voice] = process.argv.slice(2);
  if (process.platform !== "win32" || !source || !parent) {
    throw new Error('On Windows use node --experimental-strip-types scripts/narrate-windows.mjs book.txt output-folder [voice]');
  }
  if ([source, parent].some(path => /^[/\\]{2}/u.test(resolve(path)))) throw new Error("Choose a local drive.");
  const maxBytes = 20 * 1024 ** 2;
  const file = await open(source, "r");
  let bytes;
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Choose a regular UTF-8 text file.");
    if (info.size > maxBytes) throw new Error("Text file exceeds the 20 MiB limit.");
    // Bound the read even if another program grows the file after stat.
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maxBytes) throw new Error("Text file exceeds the 20 MiB limit.");
    bytes = buffer.subarray(0, length);
  } finally { await file.close(); }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (text.length > 2_000_000) throw new Error("Text exceeds the 2,000,000 character limit.");
  if (text.includes("\0")) throw new Error("Use a UTF-8 plain text file.");
  const sections = bookSections(text, 6000);
  if (!sections.length) throw new Error("No text found.");
  const title = text.slice(0, 8192).match(/^Title:[ \t]*(.+)$/imu)?.[1].trim()
    || basename(source, extname(source));
  const fileTitle = title.replace(/[^a-z0-9 ._-]/giu, " ").replace(/\s+/gu, " ").slice(0, 36).trim() || "Book";
  const digits = Math.max(3, String(sections.length).length);
  const entries = sections.map(({ text, label }, i) => ({
    file: String(i + 1).padStart(digits, "0") + " - " + fileTitle + " - " + (label.replace(/[^a-z0-9 ._-]/giu, " ").replace(/\s+/gu, " ").slice(0, 50).trim() || "Section") + ".wav",
    text: narrationText(text),
  }));
  await mkdir(parent, { recursive: true });
  const disk = await statfs(parent);
  if (disk.bavail * disk.bsize < bytes.length * 5000 + 256 * 1024 ** 2) throw new Error("Choose a folder with more free space.");
  const directory = await mkdtemp(join(resolve(parent), "StudyPod-"));
  console.log(directory, entries.length, "sections");
  const workers = Math.min(3, entries.length);
  const controller = new AbortController();
  const jobs = Array.from({ length: workers }, (_, worker) =>
    render(directory, voice, entries.filter((_, i) => i % workers === worker), controller.signal));
  try {
    await Promise.all(jobs);
  } catch (error) {
    controller.abort();
    await Promise.allSettled(jobs);
    throw error;
  }
  const files = new Set(await readdir(directory));
  if (entries.some(entry => !files.has(entry.file))) throw new Error("Incomplete book.");
  const manifest = {
    title,
    sourceSHA256: createHash("sha256").update(bytes).digest("hex"),
    tracks: await Promise.all(entries.map(async ({ file }, i) => ({ file, label: sections[i].label, size: (await stat(join(directory, file))).size }))),
  };
  await writeFile(join(directory, "book.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  await writeFile(join(directory, "book.m3u8"), entries.map(entry => entry.file).join("\n") + "\n", { flag: "wx" });
  console.log("Complete", directory);
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
