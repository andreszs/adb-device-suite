// Builds the Microsoft Store package and moves it to releases/<app>/<version>/, a folder
// next to the repository that collects Store packages for every app.
// Set RELEASES_DIR to use a different base folder.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const shell = process.platform === "win32";
const run = (command, args) => execFileSync(command, args, { stdio: "inherit", shell });
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const buildDirectory = path.resolve("release-store");

// Resolve the main checkout even from a git worktree, so packages always land in the same
// place: the folder that contains the repository.
function defaultReleasesDirectory() {
  try {
    const commonDirectory = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
    }).trim();
    return path.resolve(path.dirname(commonDirectory), "..", "releases");
  } catch {
    return path.resolve("..", "releases");
  }
}

run("npm", ["run", "build"]);
run("npx", [
  "electron-builder",
  "--win",
  "appx",
  "--x64",
  "--publish",
  "never",
  `--config.directories.output=${path.basename(buildDirectory)}`,
]);

const packages = fs.readdirSync(buildDirectory)
  .filter((name) => name.endsWith(".appx") && name.includes(`-${pkg.version}-`));
if (packages.length === 0) throw new Error(`No .appx for version ${pkg.version} was found in ${buildDirectory}.`);

const target = path.join(process.env.RELEASES_DIR || defaultReleasesDirectory(), pkg.name, pkg.version);
fs.mkdirSync(target, { recursive: true });
for (const name of packages) {
  const source = path.join(buildDirectory, name);
  const destination = path.join(target, name);
  try {
    fs.renameSync(source, destination);
  } catch {
    // Different drive: copy, then remove the original.
    fs.copyFileSync(source, destination);
    fs.rmSync(source);
  }
  console.log(`Store package: ${destination}`);
}
