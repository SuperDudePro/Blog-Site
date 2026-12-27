import type {Entry} from '../src/content/playlistDirectory';
let current:Entry[]|undefined;
export function installDirectory(value:Entry[]|undefined){current=value}
export function readDirectory(){return current}
