// Options of set entry (Ajustes): the app's own number pad instead of the system keyboard.
import { stored } from "../../../core/store.js";

const settings = stored("libreta.sets.v1", { pad: true });
export const setEntrySettings = settings.get;
export const setSetEntrySettings = settings.set;
