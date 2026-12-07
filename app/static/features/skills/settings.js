// Options of the live camera (live-session.js), kept on this device: which camera,
// the zoom last used, where the videos go and their quality. Ajustes shows all but
// the zoom, which is chosen on the camera screen.
import { stored } from "../../core/store.js";

export const DEFAULT_FOLDER = "Movies/Libreta";
/** Folders offered in Ajustes, besides typing one. */
export const FOLDERS = [
  ["Movies/Libreta", "Álbum «Libreta»"],
  ["DCIM/Camera", "Con los vídeos de la cámara"],
];

/** Video quality: [key, label, bits per second]. The camera app records at ~12 Mbps. */
export const QUALITIES = [
  ["high", "Alta (~150 MB por minuto)", 20_000_000],
  ["medium", "Media (~75 MB por minuto)", 10_000_000],
  ["low", "Baja (~40 MB por minuto)", 5_000_000],
];
export const bitrateOf = (key) => (QUALITIES.find(([k]) => k === key) || QUALITIES[1])[2];

/** Which camera: [key, label]. */
export const LENSES = [["back", "Trasera"], ["front", "Delantera"]];

const settings = stored("libreta.live.v1", { lens: "back", zoom: { back: 1, front: 1 }, folder: DEFAULT_FOLDER, quality: "medium" });
export const liveSettings = settings.get;
export const setLiveSettings = settings.set;

/** Cut each hold and failed try of an analysed video into the gallery (off by default). */
const clips = stored("libreta.clips.v1", { on: false });
export const clipSettings = clips.get;
export const setClipSettings = clips.set;

/**
 * A folder typed by the user, as Android accepts it for a video: inside Movies/ or
 * DCIM/ (no permission needed there), safe names only. "Pino" → "Movies/Pino",
 * "dcim/camera" → "DCIM/Camera", "/Movies//a/../b" → "Movies/a/b". Empty → null.
 */
export function videoFolder(text) {
  const parts = String(text || "").replaceAll("\\", "/").split("/")
    .map((p) => p.trim().replace(/[^\p{L}\p{N} _.-]/gu, "").replace(/^\.+/, "").trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const top = parts[0].toLowerCase();
  if (top === "movies") parts[0] = "Movies";
  else if (top === "dcim") parts[0] = "DCIM";
  else parts.unshift("Movies");
  if (parts[0] === "DCIM" && parts[1]?.toLowerCase() === "camera") parts[1] = "Camera";
  return parts.length > 1 ? parts.join("/") : `${parts[0]}/Libreta`;
}
