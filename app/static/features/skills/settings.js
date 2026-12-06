// Options of the live camera (live-session.js), kept on this device: the camera and
// zoom last used, and where the videos go. Ajustes shows the folder.
import { stored } from "../../core/store.js";

export const DEFAULT_FOLDER = "Movies/Libreta";
/** Folders offered in Ajustes, besides typing one. */
export const FOLDERS = [
  ["Movies/Libreta", "Álbum «Libreta»"],
  ["DCIM/Camera", "Con los vídeos de la cámara"],
];

const settings = stored("libreta.live.v1", { lens: "back", zoom: { back: 1, front: 1 }, folder: DEFAULT_FOLDER });
export const liveSettings = settings.get;
export const setLiveSettings = settings.set;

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
