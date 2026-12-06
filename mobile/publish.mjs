// npm run publish: build the APK and put it on the server, where the app finds it
// (Inicio offers the update; the server: app/api/app_update.py).
//
// Where it goes: publish.txt (one line, not in git), an scp target such as
//   myserver:apps/libreta-data/apk
// i.e. the "apk" folder next to the server's database. Needs ssh access to it.
//
// Only a committed tree is published: the version is the commit count (the app
// compares it), so each published APK is exactly one commit.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });
const out = (cmd, args) => execFileSync(cmd, args, { cwd: here, encoding: "utf8" }).trim();
const die = (msg) => { console.error(`publish: ${msg}`); process.exit(1); };

let target;
try { target = readFileSync(join(here, "publish.txt"), "utf8").trim(); }
catch { die("falta mobile/publish.txt (una línea: host:carpeta, p. ej. myserver:apps/libreta-data/apk)"); }
const m = target.match(/^([^:\s]+):(\S+)$/);
if (!m) die(`publish.txt no es host:carpeta: ${target}`);
const [, host, dir] = m;

if (out("git", ["status", "--porcelain"]) && !process.argv.includes("--dirty")) {
  die("hay cambios sin commit: publica un commit (o --dirty si de verdad quieres)");
}

run("npm", ["run", "apk"], { cwd: here });

const build = join(here, "android/app/build/outputs/apk/debug");
const meta = JSON.parse(readFileSync(join(build, "output-metadata.json"), "utf8")).elements[0];
const apk = join(build, meta.outputFile);
const bytes = readFileSync(apk);
const info = {
  version_code: meta.versionCode,
  version_name: meta.versionName,
  size: statSync(apk).size,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  published: new Date().toISOString().slice(0, 19) + "Z",   // UTC
};

// Copied under temporary names, then renamed: the app never sees a half-copied APK,
// and latest.json only names an APK that is already complete.
const tmp = mkdtempSync(join(tmpdir(), "libreta-publish-"));
try {
  writeFileSync(join(tmp, "latest.json"), JSON.stringify(info, null, 2) + "\n");
  run("ssh", ["-o", "BatchMode=yes", host, `mkdir -p '${dir}'`]);
  run("scp", ["-q", "-o", "BatchMode=yes", apk, `${host}:${dir}/libreta.apk.part`]);
  run("scp", ["-q", "-o", "BatchMode=yes", join(tmp, "latest.json"), `${host}:${dir}/latest.json.part`]);
  run("ssh", ["-o", "BatchMode=yes", host,
    `cd '${dir}' && mv libreta.apk.part libreta.apk && mv latest.json.part latest.json`]);
} finally { rmSync(tmp, { recursive: true, force: true }); }

console.log(`publish: ${info.version_name} publicada (${(info.size / 1e6).toFixed(1)} MB)`);
