import { globSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const testRoots = ["src", "backend/src", "e2e", "scripts", "hacksgiving", "mcp-server"];
const nodeTestImport = /(?:\bfrom\s*|\b(?:require|import)\s*\(\s*)["']node:test["']/;

export function discoverNodeTests() {
  return globSync(testRoots.map((dir) => `${dir}/**/*.{test,spec}.{js,mjs,cjs}`), {
    cwd: root,
    exclude: ["**/node_modules/**", "**/dist/**"],
  })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => nodeTestImport.test(readFileSync(join(root, file), "utf8")))
    .sort();
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const files = discoverNodeTests();
  if (files.length === 0) throw new Error("No Node test files discovered");
  const result = spawnSync(process.execPath, ["--test", ...process.argv.slice(2), ...files], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
