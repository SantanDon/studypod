import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";

import { buildDeploymentIdentity } from "../backend/src/deploymentIdentity.js";
export { buildDeploymentIdentity };

const isDirectExecution = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isDirectExecution) {
  const identity = buildDeploymentIdentity();
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const output = resolve(root, "backend/src/generated/deploymentIdentity.js");
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `export default Object.freeze(${JSON.stringify(identity)});\n`);
  console.log(identity ? "[deployment-identity] Generated deployment identity." : "[deployment-identity] Local build has no hosted identity.");
}
