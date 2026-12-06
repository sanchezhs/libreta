// Copies the PWA (app/static) into www/, the folder Capacitor puts inside the APK.
// Same paths the server uses: index.html at the root, everything else under /static/,
// so index.html and the modules need no changes. Left out: the service worker (the
// APK already has the files), the posture lab (a test page) and vendor/ (MediaPipe for
// the browser: the app runs it natively, see android/.../pose/). The native code's
// model is copied into the Android assets instead.
// The default server comes from server.txt (one line, e.g. https://host:8090), kept
// out of git; without it the app asks for one in Ajustes.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "app", "static");
const out = join(here, "www");
const skip = new Set(["sw.js", "lab", "vendor"]);

rmSync(out, { recursive: true, force: true });
cpSync(src, join(out, "static"), {
  recursive: true,
  filter: (p) => p === src || !skip.has(basename(p)) || dirname(p) !== src,
});
// The pose model (scripts/fetch-mediapipe.sh downloads it), for the native analysis.
const model = join(src, "vendor", "mediapipe", "pose_landmarker_full.task");
const models = join(here, "android", "app", "src", "main", "assets", "models");
if (!existsSync(model)) throw new Error(`missing ${model}: run scripts/fetch-mediapipe.sh first`);
mkdirSync(models, { recursive: true });
cpSync(model, join(models, "pose_landmarker_full.task"));

const serverFile = join(here, "server.txt");
const server = existsSync(serverFile) ? readFileSync(serverFile, "utf8").trim() : "";
const html = readFileSync(join(src, "index.html"), "utf8").replace("<head>",
  `<head>\n  <script>window.LIBRETA_SERVER = ${JSON.stringify(server)};</script>`);
writeFileSync(join(out, "index.html"), html);
console.log(`www/ ready (server: ${server || "none, set it in Ajustes"})`);
