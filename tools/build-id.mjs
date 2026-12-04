import { createHash } from "node:crypto";
import { copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
await copyFile("src/own-work-lock.py", "dist/own-work-lock.py");
const digest = createHash("sha256");
for (const file of [
  "package.json",
  "sekundanten.mjs",
  "ps-launch.json",
  "package-lock.json",
  "method-manifest.json",
  "experiment-manifest.json",
  "reviewing-text-experiment-manifest.json",
  "workspace-init-experiment-manifest.json",
  "workspace-layout.json",
  "context-declaration.json",
  "course-layout.json",
  "course-kinds.json",
  "templates/kontext.md",
  "templates/manifest.md",
  "vendor/init-basis/basis.mjs",
  "vendor/init-basis/context.mjs",
  "vendor/init-basis/examples/markers.json",
  "vendor/ps-metadata-001/metadata.mjs",
  "method-library-inventory.json",
  "tools/verify-method-library.mjs",
  "methodology/components/reviewing-and-reworking-text.md",
  "tools/build-id.mjs",
  ...(await readdir("dist", { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative("dist", join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .filter((name) => name.endsWith(".js") || name.endsWith(".py"))
    .sort()
    .map((name) => `dist/${name}`),
]) {
  digest
    .update(file + "\0")
    .update(await readFile(file))
    .update("\0");
}
const { name, version } = JSON.parse(await readFile("package.json", "utf8"));
await writeFile(
  "dist/build.json",
  JSON.stringify({ name, version, build: digest.digest("hex") }) + "\n",
);
