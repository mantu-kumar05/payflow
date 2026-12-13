// Tiny resolver so Node can run the TypeScript sources directly in tests:
// supports extension-less relative imports and the "@/..." alias.
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isFile = (p) => existsSync(p) && statSync(p).isFile();

export async function resolve(specifier, context, next) {
  let target = null;
  if (specifier.startsWith("@/")) target = path.join(root, "src", specifier.slice(2));
  else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:"))
    target = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);

  if (target) {
    for (const cand of [target, target + ".ts", path.join(target, "index.ts")]) {
      if (isFile(cand)) return next(pathToFileURL(cand).href, context);
    }
  }
  return next(specifier, context);
}
