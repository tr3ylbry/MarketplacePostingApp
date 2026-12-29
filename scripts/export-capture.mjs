import console from "node:console";
import { constants, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

// Publish only these reviewed files, even if other files are present in public/capture.
const files = [
  "index.html", "capture.css", "capture.mjs", "packet.mjs", "manifest.webmanifest", "sw.js",
  "icon-192.png", "icon-512.png", "apple-touch-icon.png",
];

function exportCapture(destination) {
  const source = resolve(import.meta.dirname, "../public/capture");
  if (realpathSync(source) !== source) throw new Error("Refusing a linked source directory.");

  // Validate all inputs before creating the destination. Never merge with an existing folder.
  const bundle = files.map(name => {
    const file = join(source, name);
    if (!lstatSync(file).isFile()) throw new Error(`Expected a regular file for ${name}.`);
    return [name, readFileSync(file, { flag: constants.O_RDONLY | constants.O_NOFOLLOW })];
  });
  mkdirSync(destination);
  for (const [name, contents] of bundle) writeFileSync(join(destination, name), contents, { flag: "wx" });
}

const [destination, ...extra] = process.argv.slice(2);
if (!destination || destination.startsWith("-") || extra.length) {
  console.log("Usage: node scripts/export-capture.mjs <new-directory>");
  if (destination !== "--help" || extra.length) process.exitCode = 1;
} else {
  try {
    exportCapture(destination);
    console.log(`Exported ${files.length} static Capture files to ${destination}.`);
  } catch (error) {
    console.error(`Capture export failed. ${error.message}`);
    process.exitCode = 1;
  }
}
