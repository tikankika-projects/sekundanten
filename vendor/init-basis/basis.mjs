/** Dependency-free reference. Host configuration and package sources are trusted.
 * Use a private operator-owned parent; this is not a hostile-writer sandbox. */
import {constants} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {homedir} from 'node:os';
import {lstat, realpath, readdir, mkdir, open, rename, unlink, rmdir, chmod, stat as followStat} from 'node:fs/promises';
import {isAbsolute, resolve, dirname, join, relative, sep, basename, win32, parse} from 'node:path';
import {randomUUID, createHash, randomBytes, timingSafeEqual} from 'node:crypto';

export const RESERVATION = '.init-workspace-reservation.json';
/** Any nova-ps-extension 0.0.x or 0.0.x.y is accepted; the reply's contractVersion stays '0.0.4'. */
export const EXTENSION = /^0\.0\.\d+(\.\d+)?$/;
/** Shared OS metadata names/patterns. Never material and never written or deleted. Non-file aliases still refuse set-up. */
export const OS_NOISE = new Set(['.DS_Store','._*','Thumbs.db','desktop.ini','Icon\r','~$*']);
export const isOsNoise = name => [...OS_NOISE].some(pattern=>pattern.endsWith('*')?name.startsWith(pattern.slice(0,-1)):entryKey(name)===entryKey(pattern));
/** Filter metadata before material admission or withheld counting; callers also exclude their service's internal entries. */
export const materialEntries = entries => entries.filter(entry=>!isOsNoise(entry.name));
async function hasForeignContent(folder) {const entries=await readdir(folder,{withFileTypes:true});return materialEntries(entries).length>0||entries.some(e=>isOsNoise(e.name)&&!e.isFile());}
export const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
export const text = v => typeof v === 'string' && v.length > 0;
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const windowsName = name => name.length<=255 && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name) && !/[. ]$/.test(name) && !/[<>:"|?*\u0000-\u001f]/.test(name);
export const entryKey = p => process.platform === 'win32' ? nameKey(p) : p;
const pathStyle = p => process.platform === 'win32' && /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(p) ? win32 : {isAbsolute,resolve,dirname,relative,sep,parse};
// Layout, marker and stored-pointer paths use canonical / separators on every platform.
export const safePath = p => text(p) && !p.includes('\\') && !p.includes(':') && !p.includes('\0') && !p.startsWith('~') && p.split('/').every(s => s && s !== '.' && s !== '..' && !isOsNoise(s) && (process.platform !== 'win32' || windowsName(s)));
export const nameKey = p => process.platform === 'win32' ? p.normalize('NFC').replaceAll('\\','/').toLowerCase() : p.normalize('NFC');
// Windows counts these paths in UTF-16 code units; the Python engine uses the same count.
const uncPath=p=>typeof p==='string'&&/^[\\/]{2}/.test(p);
const UNC_MESSAGE='Windows UNC roots and workspaces are not supported.';
const DRIVE_UNSUPPORTED_TEXT={sv:'Den här typen av enhet stöds inte. Välj en mapp på datorns egen disk.',en:"This kind of drive is not supported. Choose a folder on the computer's own disk."};
function checkDrive(s) {if(process.platform==='win32' && unknownInode(s.ino)) throw Object.assign(new Error('DRIVE_UNSUPPORTED'),{code:'DRIVE_UNSUPPORTED'});return s;}
const STATE_UNDER_APPDATA_TEXT={sv:'Inställningen stateDir får inte ligga under AppData. Välj en mapp utanför AppData.',en:'The stateDir setting must not lie under AppData. Choose a folder outside AppData.'};
const WINDOWS_PATH_MESSAGE='Windows paths are limited to 260 characters and names to 255 characters; extended-length paths are not supported.';
/** Declared names are relative to the workspace, independent of the process's working folder. */
export function checkWindowsNames(p) {
  if(process.platform==='win32' && typeof p==='string' && p.split(/[\\/]/).some(part=>part.length>255))
    throw Object.assign(new Error(WINDOWS_PATH_MESSAGE),{code:'PATH_LIMIT'});
}
export function checkWindowsPath(p) {
  if(process.platform!=='win32' || typeof p!=='string') return;
  if(uncPath(p)&&!/^[/\\]{2}[?.][/\\]/.test(p)) throw Object.assign(new Error(UNC_MESSAGE),{code:'UNC_UNSUPPORTED'});
  const paths=pathStyle(p), full=paths.resolve(p);
  if(/^[\\/]{2}[?.][\\/]/.test(p) || full.length>260 || full.slice(paths.parse(full).root.length).split(/[\\/]/).some(part=>part.length>255))
    throw Object.assign(new Error(WINDOWS_PATH_MESSAGE),{code:'PATH_LIMIT'});
}
function temporaryPath(file) {
  const token=randomBytes(8).toString('hex'),legacy='.'+basename(file)+'.'+token+'.tmp';
  const path=join(dirname(file),process.platform==='win32'||isOsNoise(legacy)?'.init-'+token+'.tmp':legacy);
  checkWindowsPath(path);return path;
}
function checkWorkspacePaths(c,root) {
  demand(!isOsNoise(basename(root)));
  for(const p of [root,...c.layout.folders.map(p=>join(root,p)),...c.layout.files.map(f=>join(root,f.path)),join(root,c.marker),join(root,RESERVATION)]) checkWindowsPath(p);
  if(process.platform==='win32') checkWindowsPath(join(dirname(join(root,c.marker)),'.init-'+'0'.repeat(16)+'.tmp'));
}
export const opaque = v => text(v) && !/[\/\\\s]/.test(v) && !v.startsWith('~');
export const pathFree = v => typeof v === 'string'
  ? !v.startsWith('/') && !/(?:^|[\s"'`(=:])(?:\/(?![\/\s]|$)|~\/|[a-z]:[\\/]|\\\\)/i.test(v)
  : Array.isArray(v) ? v.every(pathFree) : !object(v) || Object.entries(v).every(([k,value])=>pathFree(k)&&pathFree(value));
/** Confirmation tokens this process issued: one per proposed real root, bound to the configuration object, single use, never stored on disk. */
const tokens = new Map(), rootTokens = new Map(), resumeTokens = new Map();
/** A fresh confirmation token: 22 base64url characters from 16 random bytes. */
export const newToken = () => randomBytes(16).toString('base64url');
export const sameToken = (a,b) => {const x=Buffer.from(a), y=Buffer.from(b); return x.length === y.length && timingSafeEqual(x,y);};
export async function stat(p) {checkWindowsPath(p);try {return checkDrive(await lstat(p,{bigint:true}));} catch(e) {if(['ENOENT','ENOTDIR'].includes(e.code)) return null; throw e;}}
export function demand(condition) {if (!condition) throw new Error('Invalid configuration');}
/** Fixed inventories are available data; callers explicitly select their inventory and language. */
export const COMMON_PERSON_TEXTS = {
  "codes": {
    "DRIVE_UNSUPPORTED": {
      "sv": "Den här typen av enhet stöds inte. Välj en mapp på datorns egen disk.",
      "en": "This kind of drive is not supported. Choose a folder on the computer's own disk."
    },
    "STATE_UNDER_APPDATA": {
      "sv": "Inställningen stateDir får inte ligga under AppData. Välj en mapp utanför AppData.",
      "en": "The stateDir setting must not lie under AppData. Choose a folder outside AppData."
    },
    "ROOT_REQUIRED": {
      "sv": "Välj och bekräfta tjänstens tillåtna rotmapp.",
      "en": "Choose and confirm the service's allowed root folder."
    },
    "ROOT_INVALID": {
      "sv": "Roten måste vara en befintlig mapp utan länk.",
      "en": "The root must be an existing folder without a link."
    },
    "INVALID_INPUT": {
      "sv": "Ange antingen en rot eller en plats, i rätt läge.",
      "en": "Specify either a root or a location, in the appropriate mode."
    },
    "NEEDS_CONFIRMATION": {
      "sv": "Ett uttryckligt ja krävs före skapandet.",
      "en": "An explicit yes is required before creation."
    },
    "LOCATION_REQUIRED": {
      "sv": "Välj en plats för arbetsytan.",
      "en": "Choose a location for the workspace."
    },
    "LOCATION_INVALID": {
      "sv": "Platsen är ogiltig eller ligger utanför det tillåtna området.",
      "en": "The location is invalid or outside the allowed area."
    },
    "LOCATION_NOT_ALLOWED_IN_BOX": {
      "sv": "Platsen är redan vald i värdkonfigurationen. Ange ingen plats.",
      "en": "The host configuration already chooses the location. Supply no location."
    },
    "FOREIGN_FOLDER": {
      "sv": "Mappen innehåller främmande filer. Välj en tom mapp.",
      "en": "The folder contains other files. Choose an empty folder."
    },
    "SERVICE_OVERLAP": {
      "sv": "Platsen överlappar en annan tjänsts arbetsyta.",
      "en": "The location overlaps another service's workspace."
    },
    "WORKSPACE_OVERLAP": {
      "sv": "Platsen överlappar en befintlig arbetsyta.",
      "en": "The location overlaps an existing workspace."
    },
    "LAYOUT_INVALID": {
      "sv": "Värdkonfigurationen eller installationsunderlaget är ogiltigt.",
      "en": "The host configuration or installation sources are invalid."
    },
    "PARTIAL": {
      "sv": "En påbörjad eller ofullständig installation har bevarats. Ingen reparation utfördes.",
      "en": "An incomplete installation has been preserved. No repair was performed."
    },
    "UNKNOWN": {
      "sv": "Arbetsytans tillstånd kunde inte fastställas. Ingen färdig installation intygas.",
      "en": "The workspace state could not be established. No complete installation is certified."
    },
    "NOT_INITIALISED": {
      "sv": "Arbetsytan har inte färdigställts. Ingen ändring utfördes.",
      "en": "The workspace has not been initialised. No change was made."
    },
    "MODE_MISMATCH": {
      "sv": "Arbetsytan skapades i ett annat läge. Ingen ändring utfördes.",
      "en": "The workspace was created in another mode. No change was made."
    },
    "DECLINED": {
      "sv": "Inget ja gavs. Inget skapades.",
      "en": "No yes was given. Nothing was created."
    },
    "CONFIRMATION_INVALID": {
      "sv": "Bekräftelsen är ogiltig eller redan använd. Ingen ändring utfördes.",
      "en": "The confirmation is invalid or already used. No change was made."
    },
    "CONFIRMATION_TOKEN_REQUIRED": {
      "sv": "Ett uttryckligt ja från personen krävs. Ingen ändring utfördes.",
      "en": "An explicit yes from the person is required. No change was made."
    },
    "CONTEXT_DECLARATION_REQUIRED": {
      "sv": "Steg 2 saknar en tjänstedeklaration. Inga dokument skapades.",
      "en": "Step 2 has no service declaration. No documents were created."
    },
    "WORKSPACE_MISMATCH": {
      "sv": "Arbetsytan stämmer inte med den valda. Ingen ändring utfördes.",
      "en": "The workspace does not match the selected one. No change was made."
    },
    "TEMPLATE_MISSING": {
      "sv": "En installerad mall saknas eller har ändrats. Ingen ändring utfördes.",
      "en": "An installed template is missing or has changed. No change was made."
    },
    "POINTER_MISSING": {
      "sv": "Ingen pekare finns.",
      "en": "No pointer exists."
    },
    "POINTER_INVALID": {
      "sv": "Pekaren är ogiltig.",
      "en": "The pointer is invalid."
    },
    "POINTER_TARGET_MISSING": {
      "sv": "Pekarens mål saknas.",
      "en": "The pointer target is missing."
    }
  },
  "initDetails": {
    "DRIVE_UNSUPPORTED": {
      "sv": "Den här typen av enhet stöds inte. Välj en mapp på datorns egen disk.",
      "en": "This kind of drive is not supported. Choose a folder on the computer's own disk."
    },
    "STATE_UNDER_APPDATA": {
      "sv": "Inställningen stateDir får inte ligga under AppData. Välj en mapp utanför AppData.",
      "en": "The stateDir setting must not lie under AppData. Choose a folder outside AppData."
    },
    "FILE_OPEN": {
      "sv": "Ett annat program har filen öppen.",
      "en": "Another program has the file open."
    },
    "PATH_LIMIT": {
      "sv": "Windows-sökvägar får ha högst 260 tecken och namn högst 255 tecken; utökade sökvägar stöds inte.",
      "en": "Windows paths are limited to 260 characters and names to 255 characters; extended-length paths are not supported."
    },
    "UNC_UNSUPPORTED": {
      "sv": "Windows UNC-rötter och arbetsytor stöds inte.",
      "en": "Windows UNC roots and workspaces are not supported."
    }
  },
  "questions": {
    "root": {
      "sv": "Bekräftar du denna rotmapp?",
      "en": "Confirm this root folder?"
    },
    "location": {
      "sv": "Bekräftar du denna plats?",
      "en": "Confirm this location?"
    },
    "remember": {
      "sv": "Ska denna plats kommas ihåg?",
      "en": "Remember this location?"
    },
    "resume": {
      "sv": "Ska den avbrutna installationen av den här arbetsytan slutföras?",
      "en": "Finish the interrupted set-up of this workspace?"
    }
  },
  "contextCodes": {
    "CONTEXT_DECLARATION_REQUIRED": {
      "sv": "Steg 2 saknar en tjänstedeklaration. Inga dokument skapades.",
      "en": "Step 2 has no service declaration. No documents were created."
    },
    "NEEDS_CONFIRMATION": {
      "sv": "Ett uttryckligt ja krävs innan dina dokument skapas.",
      "en": "An explicit yes is required before your documents are created."
    },
    "CONFIRMATION_TOKEN_REQUIRED": {
      "sv": "Ett uttryckligt ja från personen krävs. Ingen ändring utfördes.",
      "en": "An explicit yes from the person is required. No change was made."
    },
    "CONFIRMATION_INVALID": {
      "sv": "Bekräftelsen är ogiltig eller redan använd. Ingen ändring utfördes.",
      "en": "The confirmation is invalid or already used. No change was made."
    },
    "DECLINED": {
      "sv": "Inget ja gavs. Inga dokument skapades.",
      "en": "No yes was given. No documents were created."
    },
    "NOT_INITIALISED": {
      "sv": "Arbetsytan har inte färdigställts. Ingen ändring utfördes.",
      "en": "The workspace has not been initialised. No change was made."
    },
    "WORKSPACE_MISMATCH": {
      "sv": "Arbetsytan stämmer inte med den valda. Ingen ändring utfördes.",
      "en": "The workspace does not match the selected one. No change was made."
    },
    "TEMPLATE_MISSING": {
      "sv": "En installerad mall saknas eller har ändrats. Ingen ändring utfördes.",
      "en": "An installed template is missing or has changed. No change was made."
    },
    "INVALID_INPUT": {
      "sv": "Begäran innehåller otillåtna eller felaktiga fält. Ingen ändring utfördes.",
      "en": "The request contains invalid or disallowed fields. No change was made."
    },
    "UNKNOWN": {
      "sv": "Dokumentens tillstånd kunde inte fastställas. Inget intygas som skapat.",
      "en": "The document state could not be established. No created documents are certified."
    }
  }
};
/** Exact declared tags only; no regional reduction, inferred language or default inventory. */
// RFC 5646 syntax only: no registry lookup, canonicalisation or language inference.
const GRANDFATHERED_TAGS = new Set('en-gb-oed i-ami i-bnn i-default i-enochian i-hak i-klingon i-lux i-mingo i-navajo i-pwn i-tao i-tay i-tsu sgn-be-fr sgn-be-nl sgn-ch-de art-lojban cel-gaulish no-bok no-nyn zh-guoyu zh-hakka zh-min zh-min-nan zh-xiang'.split(' '));
const LANGUAGE_TAG = /^(?:[a-z]{2,3}(?:-[a-z]{3}){0,3}|[a-z]{4}|[a-z]{5,8})(?:-[a-z]{4})?(?:-(?:[a-z]{2}|[0-9]{3}))?(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*(?:-[0-9a-wy-z](?:-[a-z0-9]{2,8})+)*(?:-x(?:-[a-z0-9]{1,8})+)?$/i;
export function languageTag(value) {
  if(typeof value !== 'string' || /[^A-Za-z0-9-]/.test(value)) return false;
  const tag=value.toLowerCase();
  if(GRANDFATHERED_TAGS.has(tag) || /^x(?:-[a-z0-9]{1,8})+$/.test(tag)) return true;
  if(!LANGUAGE_TAG.test(value)) return false;
  const variants=new Set(),extensions=new Set();let extension=false;
  for(const part of tag.split('-').slice(1)) {
    if(part==='x') break;
    if(part.length===1) {if(extensions.has(part)) return false;extensions.add(part);extension=true;}
    else if(!extension && (part.length>=5 || /^[0-9][a-z0-9]{3}$/.test(part))) {if(variants.has(part)) return false;variants.add(part);}
  }
  return true;
}
export function validateTextEntry(entry) {
  if(typeof entry === 'string') {demand(text(entry));return;}
  demand(object(entry));
  const keys=Object.keys(entry);
  demand(keys.every(languageTag) && new Set(keys.map(k=>k.toLowerCase())).size === keys.length && Object.values(entry).every(text));
}
// The configured language remains the fallback; an inventory key names the text actually selected.
function textSelection(config, entry) {
  try {validateTextEntry(entry);} catch {return {};}
  if(typeof entry === 'string') return {text:entry};
  if(!languageTag(config?.language)) return {};
  const keys=Object.keys(entry), person=languageTag(config.personLanguage) ? keys.find(k=>k.toLowerCase()===config.personLanguage.toLowerCase()) : undefined;
  const language=person ?? keys.find(k=>k.toLowerCase()===config.language.toLowerCase());
  return language === undefined ? {} : {text:entry[language],language};
}
export function selectText(config, entry) {return textSelection(config,entry).text;}
export function languageContext(config, entry) {
  const c=object(config)?config:{}, language=textSelection(c,entry).language ?? c.language;
  return {personLanguage:languageTag(c.personLanguage)?c.personLanguage:null,...(languageTag(language)?{language}:{})};
}
export function messageFor(c,code) {
  const entry=c?.personTexts?.codes?.[code], message=selectText(c,entry);
  return {...languageContext(c,entry),...(message !== undefined ? {message}:{})};
}
export const languageBinding = c => JSON.stringify([c.language??null,c.personLanguage??null,c.personTexts??null,c.questionText??null,c.questionSchema??null,c.questionBindings??null]);
export function questionFor(c, question, entry) {
  return {...question,...languageContext(c,entry),questionText:structuredClone(entry),selectedText:selectText(c,entry),
    ...(c.questionSchema !== undefined ? {questionSchema:structuredClone(c.questionSchema)}:{}),...(c.questionBindings !== undefined ? {questionBindings:structuredClone(c.questionBindings)}:{})};
}
function validateTexts(c) {
  demand(languageTag(c.language) && (c.personLanguage == null || languageTag(c.personLanguage)));
  demand(object(c.personTexts));
  for(const group of Object.values(c.personTexts)) {demand(object(group));for(const entry of Object.values(group)) validateTextEntry(entry);}
  if(c.questionText != null) validateTextEntry(c.questionText);
}

export function ancestors(p) {
  if(process.platform==='win32') {
    const paths=pathStyle(p),rawRoot=paths.parse(p).root,root=paths===win32?win32.normalize(rawRoot):rawRoot;
    if(p===rawRoot) return [];
    const parts=p.slice(rawRoot.length).split(/[\\/]/),parents=parts.slice(0,-1).map((_,i)=>root?(paths===win32?win32.join(root,...parts.slice(0,i+1)):join(root,...parts.slice(0,i+1))):parts.slice(0,i+1).join('/'));
    return root?[root,...parents]:parents;
  }
  const parts=p.split('/');return parts.slice(0,-1).map((_,i)=>parts.slice(0,i+1).join('/'));
}

function validateScopes(list) {
  demand(Array.isArray(list) && list.length > 0 && pathFree(list));
  const scopes = new Map();
  for (const s of list) {demand(object(s) && opaque(s.ref) && text(s.kind) && !scopes.has(s.ref)); scopes.set(s.ref,s);}
  for (const s of scopes.values()) {
    const seen=new Set([s.ref]); let p=s.parentRef;
    while(p !== undefined) {demand(scopes.has(p) && !seen.has(p)); seen.add(p); p=scopes.get(p).parentRef;}
  }
  demand([...scopes.values()].some(s=>s.kind === 'workspace' && s.parentRef === undefined));
  return scopes;
}
/** `folders` binds component folders to the installed layout; null (a legacy form, whose layout is not the current one) only demands a safe relative path. */
function validateComponents(list, scopes, folders) {
  demand(Array.isArray(list) && pathFree(list));
  const ids = new Set();
  for (const c of list) {
    demand(object(c) && text(c.id) && text(c.label) && text(c.kind) && (folders ? folders.has(c.folder) : safePath(c.folder)));
    demand(object(c.scope) && opaque(c.scope.ref) && scopes.has(c.scope.ref) && scopes.get(c.scope.ref).kind === c.scope.kind);
    demand(Array.isArray(c.presentation) && c.presentation.every(text));
    demand(!ids.has(JSON.stringify([c.scope.ref,c.id]))); ids.add(JSON.stringify([c.scope.ref,c.id]));
  }
}
export function validateLayout(layout, marker, markers) {
  demand(object(layout) && Array.isArray(layout.folders) && Array.isArray(layout.files));
  const folders = new Set(layout.folders), files = new Set(layout.files.map(f=>f?.path));
  demand(folders.size === layout.folders.length && files.size === layout.files.length);
  demand(new Set([...folders,...files].map(entryKey)).size === folders.size+files.size);
  for(const p of [...folders,...files,marker]) checkWindowsNames(p);
  demand([...folders,...files].every(safePath));
  const reserved = [RESERVATION,...markers.map(m=>m.path)];
  demand(![...folders,...files].some(p => reserved.some(r=>entryKey(p) === entryKey(r) || entryKey(p).startsWith(entryKey(r)+'/'))));
  demand(![...folders].some(p=>files.has(p)));
  demand([...folders,...files,marker].every(p=>ancestors(p).every(a=>folders.has(a))));
  validateComponents(layout.components, validateScopes(layout.scopes), folders);
  if(Object.hasOwn(layout,'inbox')) {
    demand(safePath(layout.inbox) && !layout.inbox.includes('/') && folders.has(layout.inbox));
    demand(layout.components.every(c=>c.folder!==layout.inbox && !c.folder.startsWith(layout.inbox+'/') && !layout.inbox.startsWith(c.folder+'/')));
  }
  for(const f of layout.files) {demand(object(f) && text(f.source));checkWindowsPath(f.source);}
  return layout;
}
/** A legacy field is a name (presence only) or {name, type}: present and of that JSON type; `object` is neither null nor an array. */
const typed = {string:v=>typeof v === 'string', boolean:v=>typeof v === 'boolean', number:v=>typeof v === 'number', object, array:Array.isArray};
const fieldName = f => text(f) ? f : f.name;
function validateFields(fields) {
  demand(Array.isArray(fields) && fields.length > 0);
  for (const f of fields) demand(text(f) || (object(f) && text(f.name) && text(f.type) && Object.hasOwn(typed,f.type)));
  demand(new Set(fields.map(fieldName)).size === fields.length);
}
const carries = (r,fields) => object(r) && fields.every(f => Object.hasOwn(r,fieldName(f)) && (text(f) || typed[f.type](r[f.name])));
/** Declared legacy forms are recognised read-only and never written, repaired, completed or migrated. Absent means none. */
function validateLegacy(c) {
  const legacy = c.legacy === undefined ? [] : c.legacy;
  demand(Array.isArray(legacy));
  const ids = new Set();
  for (const e of legacy) {
    demand(object(e) && ['marker','layout'].includes(e.kind) && opaque(e.id) && !ids.has(e.id)); ids.add(e.id);
    validateComponents(e.components === undefined ? [] : e.components, validateScopes(e.scopes), null);
    if (e.kind === 'marker') {
      // The path may equal the current marker path: an older marker form may share it. Never the reservation or another service's marker, nor beneath them.
      const reserved=[RESERVATION,...c.markers.filter(m=>m.service !== c.service).map(m=>m.path)];
      demand(safePath(e.path) && !reserved.some(r=>entryKey(e.path) === entryKey(r) || entryKey(e.path).startsWith(entryKey(r)+'/')));
      validateFields(e.fields);
    } else {
      // A bare folder shape is trusted only where an administrator has preset the root.
      demand(c.mode === 'box' && Array.isArray(e.folders) && e.folders.length > 0 && e.folders.every(safePath));
      const folders = new Set(e.folders);
      demand(new Set(e.folders.map(entryKey)).size === e.folders.length && e.folders.every(p=>ancestors(p).every(a=>folders.has(a))));
      // The form is tolerant of other content, so the former exactness lists are refused rather than ignored.
      demand(e.absentFiles === undefined && e.emptyFolders === undefined);
      // Optional required files: safe, unique paths whose ancestors are declared folders. An absent list means no check.
      const paths = (list,key) => {if (list === undefined) return []; demand(Array.isArray(list)); const ps=list.map(key); demand(ps.every(safePath) && new Set(ps.map(entryKey)).size === ps.length && ps.every(p=>ancestors(p).every(a=>folders.has(a)))); return list;};
      for (const f of paths(e.requiredFiles,f=>object(f) ? f.path : undefined)) if (f.fields !== undefined) validateFields(f.fields);
    }
  }
}
export const absolute = p => {
  if(!text(p) || p.includes('\0') || (process.platform==='win32'&&uncPath(p))) return false;
  const paths=pathStyle(p);
  if(!paths.isAbsolute(p) || (process.platform==='win32' ? nameKey(paths.resolve(p))!==nameKey(p) : paths.resolve(p)!==p)) return false;
  return process.platform!=='win32' || p.slice(paths.parse(p).root.length).split(/[\\/]/).every(windowsName);
};
/** Local mode keeps a pointer where the service gave a state directory. */
export function within(p,folder) {
  const paths=pathStyle(folder), rel=paths.relative(entryKey(folder),entryKey(p));
  return Boolean(rel && rel!=='..' && !rel.startsWith('..'+paths.sep) && !paths.isAbsolute(rel));
}
const pointing = c => c.mode === 'local' && c.stateDir !== undefined;
export function validateConfig(c) {
  demand(object(c));validateTexts(c);
  demand(object(c) && /^[a-z][a-z0-9_-]*$/.test(c.service) && text(c.version) && pathFree(c.version) && typeof c.extension === 'string' && EXTENSION.test(c.extension));
  checkWindowsNames(c.marker);
  demand(['local','box'].includes(c.mode) && safePath(c.marker) && entryKey(c.marker) !== entryKey(RESERVATION));
  demand(Array.isArray(c.markers) && c.markers.length > 0);
  for(const m of c.markers) checkWindowsNames(m?.path);
  demand(c.markers.every(m=>object(m) && text(m.service) && safePath(m.path) && entryKey(m.path) !== entryKey(RESERVATION)));
  demand(new Set(c.markers.map(m=>entryKey(m.path))).size === c.markers.length);
  demand(c.markers.some(m=>m.service === c.service && m.path === c.marker));
  validateLayout(c.layout,c.marker,c.markers);
  validateLegacy(c);
  checkWindowsPath(c.stateDir);checkWindowsPath(c.allowedRoot);checkWindowsPath(c.boxRoot);
  if(c.stateDir !== undefined) demand(absolute(c.stateDir));
  if(c.allowedRoot !== undefined) demand(absolute(c.allowedRoot));
  if(c.mode === 'local') demand(c.allowedRoot !== undefined || c.stateDir !== undefined);
  // rootName names the proposed root; workspaceName, the location proposed under it. Each is one safe, visible segment.
  for(const name of [c.rootName,c.workspaceName]) if(name !== undefined) {checkWindowsNames(name);demand(safePath(name) && !name.includes('/') && !name.includes('..') && !name.startsWith('.') && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(name));}
}
/** The person's home folder as its real path, NFC; null where the home is no absolute path. */
async function homeFolder() {
  const home=homedir(); if(!absolute(home)) return null;
  return (await realpath(home).catch(()=>home)).normalize('NFC');
}
/** The root init proposes: the service's word for it under the person's home folder, NFC. */
const proposedRoot = async c => join(await homeFolder() ?? homedir(),c.rootName ?? 'Workspace').normalize('NFC');
/** Where a chosen root may not lie, per platform: system folders, and mounted volumes as a base and the number of parts
 * that make up a volume's own top folder (/Volumes/<name>, /media/<user>/<name>, /run/media/<user>/<name>, /mnt/<name>). */
export const ROOT_LIMITS = {
  darwin:{system:['/System','/Library','/Applications','/usr','/bin','/sbin','/etc','/var','/private','/opt','/dev','/cores'],volumes:[{base:'/Volumes',depth:1}]},
  win32:{system:['C:\\Windows','C:\\Program Files','C:\\Program Files (x86)','C:\\ProgramData'],volumes:[{base:'C:\\',depth:0}]},
  linux:{system:['/usr','/bin','/sbin','/etc','/var','/opt','/proc','/sys','/dev','/boot','/lib','/lib64','/run','/srv','/root'],volumes:[{base:'/media',depth:2},{base:'/run/media',depth:2},{base:'/mnt',depth:1}]},
};
const under = (p,folder) => {p=nameKey(p);folder=nameKey(folder);return p.startsWith(folder.endsWith('/') ? folder : folder+'/');};
function rootLimits(p) {
  const limits=ROOT_LIMITS[process.platform] ?? {system:[],volumes:[]};
  if(process.platform!=='win32' || pathStyle(p)!==win32) return limits;
  const root=win32.parse(p).root;
  return {system:[...limits.system.map(s=>win32.join(root,win32.relative('C:\\',s))),
    ...['SystemRoot','windir','ProgramFiles','ProgramFiles(x86)','ProgramData'].map(key=>process.env[key]).filter(p=>p&&win32.isAbsolute(p))],
    volumes:[{base:root,depth:0}]};
}
/** A folder's identity, following links (a listed /var is /private/var); null where nothing is there. */
async function folderIdentity(p) {try {const s=await followStat(p,{bigint:true}); return s.ino===0n ? null : `${s.dev}:${s.ino}`;} catch {return null;}}
/** The identities of p and each folder above it, up to '/': index i is the folder i levels above p. */
async function identityChain(p) {const ids=[]; for(let q=p;;q=pathStyle(q).dirname(q)) {ids.push(await folderIdentity(q)); if(pathStyle(q).dirname(q) === q) return ids;}}
/** A root the person chooses lies strictly inside the home folder or a mounted volume, never at or above the home, never in a system folder.
 * The home is decided first, so a home inside a listed system folder (/var/home/<user>) still holds roots; a system folder that holds a
 * volume's base (/run holds /run/media) does not refuse a folder inside that volume, while one inside a volume does.
 * Existing folders are compared by identity, so no link, alias or case spelling passes for another; a listed folder that does not exist here by its NFC path. */
export async function chosenRootAllowed(p) {
  if(process.platform==='win32'&&uncPath(p)) return false;
  const home=await homeFolder(), {system,volumes}=rootLimits(p);
  const ids=await identityChain(p), homeIds=home === null ? [] : await identityChain(home), homeId=homeIds[0] ?? null;
  if(nameKey(p) === nameKey(pathStyle(p).parse(p).root) || (home !== null && (nameKey(p) === nameKey(home) || under(home,p) || (ids[0] !== null && homeIds.includes(ids[0]))))) return false;
  if(home !== null && (homeId !== null ? ids.slice(1).includes(homeId) : under(p,home))) return nameKey(home) !== nameKey(pathStyle(home).parse(home).root);
  // How many levels above p a listed folder lies (0 where p is that folder), or -1 where p is not inside it.
  const above=async listed => {const s=listed.normalize('NFC'), id=await folderIdentity(s); return id !== null ? ids.indexOf(id) : nameKey(p) === nameKey(s) ? 0 : under(p,s) ? pathStyle(s).relative(s,p).split(pathStyle(s).sep).length : -1;};
  // The innermost volume p lies in, beyond the volume's own top folder.
  let volume=-1;
  for(const v of volumes) {const at=await above(v.base); if(at > v.depth && (volume < 0 || at < volume)) volume=at;}
  for(const listed of system) {const at=await above(listed); if(at >= 0 && !(volume >= 0 && at > volume)) return false;}
  return volume >= 0;
}
const POINTER_LIMIT = 4096;
const pointerFile = async (stateDir,allowedRoot) => join(stateDir,digest(Buffer.from(await realpath(allowedRoot),'utf8')));
/** One line: the root relative to the allowed root, '/'-separated, NFC, UTF-8, no leading '/', no trailing newline. Written atomically beside itself. */
async function writePointer(c,root) {
  await writeStateLine(c.stateDir,await pointerFile(c.stateDir,c.allowedRoot),await pointerLine(c,root));
}
/** Ordinarily only the state folder and its parent may be made. The exact Windows
 * profile/.local/state/<one segment> default may also make .local, within the guarded profile. */
async function stateFolder(stateDir) {
  const folders=[dirname(stateDir),stateDir];
  if(process.platform==='win32') {
    const home=await realpath(homedir()),canonical=await canonicalLocation(stateDir),paths=pathStyle(home);
    const leaf=nameKey(canonical).split('/').at(-1);
    if(nameKey(home)!==nameKey(paths.parse(home).root) && nameKey(canonical)===nameKey(paths.resolve(home,'.local','state',leaf)) && windowsName(leaf) && !isOsNoise(leaf))
      folders.unshift(dirname(dirname(stateDir)));
  }
  for(const folder of folders) {
    demand(!isOsNoise(basename(folder)));
    if(!await stat(folder)) {await directory(dirname(folder)); try {await mkdir(folder,{mode:0o700}); if(process.platform !== 'win32') await chmod(folder,0o700);} catch(e) {if(e.code !== 'EEXIST') throw e;}}
    await directory(folder);
  }
}
const FILE_OPEN_MESSAGE='Another program has the file open.';
const failureCode=(error,fallback)=>['DRIVE_UNSUPPORTED','STATE_UNDER_APPDATA'].includes(error?.code)?error.code:error?.code==='STATE_LOCATION_INVALID'?'LOCATION_INVALID':fallback;
export function failureDetail(error, config) {
  if(error?.code === 'STATE_LOCATION_INVALID' && error.cause) return failureDetail(error.cause,config);
  if(!['DRIVE_UNSUPPORTED','STATE_UNDER_APPDATA','FILE_OPEN','PATH_LIMIT','UNC_UNSUPPORTED'].includes(error?.code)) return {};
  const entry=config?.personTexts?.initDetails?.[error.code], message=selectText(config,entry);
  return {...languageContext(config,entry),...(message !== undefined?{message}:{})};
}

/** All handles are closed before replacement. Windows sharing violations get three retries, with 10/20/40 ms backoff. */
async function replaceFile(source,target,before=async()=>{}) {
  const identity=await regularStat(source);
  for(let attempt=0;;attempt++) {
    await before();
    demand(sameIdentity(identity,await regularStat(source)));
    if(process.platform==='win32') {await noLinks(target,true);if(await stat(target)) await regularStat(target);}
    try {await rename(source,target);return;}
    catch(error) {
      if(process.platform!=='win32' || !['EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
      if(attempt===3) throw Object.assign(new Error(FILE_OPEN_MESSAGE),{code:'FILE_OPEN'});
      await delay(10*2**attempt);
    }
  }
}
/** Pointer and allowed-root share an atomic, no-follow writer and strict bounded UTF-8 reader. */
async function writeStateLine(stateDir,file,line) {
  checkWindowsPath(file);const temporary=temporaryPath(file);
  await stateFolder(stateDir);
  const guards=[await directory(dirname(stateDir)),await directory(stateDir)];
  // Cleanup is entered only after this call owns the exclusive creation.
  const f=await openFile(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW ?? 0),0o600);
  try {
    try {if(process.platform !== 'win32') await f.chmod(0o600); await f.writeFile(Buffer.from(line,'utf8')); await f.sync();} finally {await f.close();}
    await replaceFile(temporary,file,()=>still(guards));
  } catch(error) {await unlink(temporary).catch(()=>{}); throw error;}
  await syncDirectory(stateDir);
}
async function readStateLine(file) {
  const s=await stat(file); demand(s?.isFile() && Number(s.size) <= POINTER_LIMIT);
  const f=await openFile(file,constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0));
  let bytes; try {const held=await f.stat(); demand(held.isFile() && held.size <= POINTER_LIMIT); bytes=Buffer.alloc(POINTER_LIMIT+1); const read=await f.read(bytes,0,bytes.length,0); bytes=bytes.subarray(0,read.bytesRead);} finally {await f.close();}
  demand(bytes.length <= POINTER_LIMIT);
  const line=new TextDecoder('utf-8',{fatal:true}).decode(bytes).normalize('NFC');
  demand(line && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(line)); return line;
}
async function effectiveRoot(c) {
  if(c.allowedRoot !== undefined) return c.allowedRoot;
  if(!pointing(c)) return null;
  try {await directory(c.stateDir); const line=await readStateLine(join(c.stateDir,'allowed-root')); demand(absolute(line)); await directory(line); return line;} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return null;}
}
/** A retained pointer identifies a previously selected allowed root, even if its last workspace is gone. Recognition stays read-only. */
async function previousWorkspace(c,root) {
  if(!pointing(c)) return false;
  for(let ancestor=dirname(root);;ancestor=dirname(ancestor)) {
    try {demand(pointerParts(await readStateLine(await pointerFile(c.stateDir,ancestor)))); return true;} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;}
    if(dirname(ancestor) === ancestor) return false;
  }
}
/** The real path of the root, final component included, relative to the allowed root's, '/'-separated and NFC; a root whose real path leaves the allowed root has no line. */
async function pointerLine(c,root) {
  const line=relative(await realpath(c.allowedRoot),await realpath(root));
  demand(within(await realpath(root),await realpath(c.allowedRoot)));
  return line.split(sep).join('/').normalize('NFC');
}
/** Writes the pointer and says whether it was written: a failed write never undoes a complete workspace. */
async function rememberRoot(c,root) {try {await writePointer(c,root); return {pointer:'written'};} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return {pointer:'not-written',...failureDetail(error,c)};}}
/** Whether the pointer already names this root, read as any reader reads it and compared with the line the writer would write. */
async function pointsHere(c,root) {
  const found=await readPointer(c.stateDir,c.allowedRoot,c.marker,c);
  if(found.code==='DRIVE_UNSUPPORTED') throw Object.assign(new Error(found.message),{code:found.code});
  try {return found.ok && found.relative === await pointerLine(c,root);} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return false;}
}
/** A fresh token for this root, bound to the configuration object; it replaces any earlier token for the root.
 * Tokens are keyed by the NFC form of the path, so a proposal returned in another normalisation finds its token. */
function issue(c,root,map=tokens) {const token=newToken(); map.set(root.normalize('NFC'),{token,config:c,binding:languageBinding(c)}); return {token};}
/** The teacher's explicit yes for this root, decided alike for a creation and for remembering a recognised workspace:
 * {confirmedBy} on a yes, otherwise the refusal's code and, where a token was issued, the confirmation. A bare true never confirms. */
async function confirmation(c,root,confirm,askHost,question,map=tokens) {
  if(confirm === true) return {code:'CONFIRMATION_TOKEN_REQUIRED'};
  if(typeof confirm === 'string') {
    const key=root.normalize('NFC'), issued=map.get(key);
    if(!issued || issued.config !== c || issued.binding !== languageBinding(c) || !sameToken(issued.token,confirm)) return {code:'CONFIRMATION_INVALID'};
    demand(selectText(c,c.personTexts?.questions?.[question.purpose??'location']) !== undefined);
    map.delete(key); return {confirmedBy:'token'};
  }
  const binding=languageBinding(c), supplied=questionFor(c,question,c.personTexts?.questions?.[question.purpose??'location']);
  demand(supplied.selectedText !== undefined);
  if(askHost) {const answer=await askHost(supplied);if(binding !== languageBinding(c)) return {code:'CONFIRMATION_INVALID'};return answer === 'accept' ? {confirmedBy:'host'} : {code:'DECLINED'};}
  return {code:'NEEDS_CONFIRMATION',confirmation:issue(c,root,map)};
}
/** A recognised current workspace needs no yes, but writing its pointer does: a pointer that names this root is kept; one that is missing or names
 * anything else is written only on the teacher's yes, asked as for a creation; without one nothing is written and, where no host asks, a token is offered. */
async function rememberOnYes(c,root,confirm,askHost,authority=c) {
  if(await pointsHere(c,root)) return {pointer:'kept'};
  let yes;
  try {yes=await confirmation(authority,root,confirm,askHost,{path:root,purpose:'remember'});} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return {pointer:'not-written'};}
  if(yes.confirmedBy) return await rememberRoot(c,root);
  return {pointer:'not-written',...(askHost ? {} : {confirmation:yes.confirmation ?? issue(authority,root)})};
}
const pointerParts = s => s.length > 0 && !s.startsWith('/') && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s) && s.split('/').every(part => part.length > 0 && part !== '..' && !part.startsWith('.'));
/** Reads the service's pointer: {ok:true, relative} or {ok:false, code}. Any refusal means not initialised, with the reason; nothing is guessed or written. */
export async function readPointer(stateDir, allowedRoot, marker, textConfig) {
  const refuse=code=>({ok:false,code,...messageFor(textConfig,code)});
  try {checkWindowsPath(stateDir);checkWindowsPath(allowedRoot);} catch(error) {return {...refuse(failureCode(error,'POINTER_INVALID')),...failureDetail(error,textConfig)};}
  if(!absolute(stateDir) || !absolute(allowedRoot) || !safePath(marker)) return refuse('POINTER_INVALID');
  try {await checkStateLocation(stateDir);} catch(error) {return {...refuse(failureCode(error,'POINTER_INVALID')),...failureDetail(error,textConfig)};}
  let file; try {file=await pointerFile(stateDir,allowedRoot);} catch {return refuse('POINTER_MISSING');}
  let relativePath;
  try {
    if(!await stat(file)) return refuse('POINTER_MISSING');
    relativePath=await readStateLine(file);
    demand(pointerParts(relativePath));
  } catch(error) {return {...refuse(failureCode(error,'POINTER_INVALID')),...failureDetail(error,textConfig)};}
  // Each part names exactly one real folder, compared after normalisation; no link is followed and the marker must be a regular file.
  try {
    let current=await realpath(allowedRoot);
    // The pointer's parts, then the marker's folders, one segment at a time.
    for(const part of [...relativePath.split('/'),...marker.split('/').slice(0,-1)]) {
      const found=(await readdir(current,{withFileTypes:true})).filter(e=>nameKey(e.name) === nameKey(part));
      demand(found.length === 1 && found[0].isDirectory()); current=join(current,found[0].name);await directory(current);
    }
    await regularStat(join(current,basename(marker)));
  } catch(error) {return {...refuse(failureCode(error,'POINTER_TARGET_MISSING')),...failureDetail(error,textConfig)};}
  return {ok:true,relative:relativePath};
}
/** A real folder, reached through no link. POSIX compares real paths after NFC; Windows also verifies alias identities in the canonical parent. */
export async function directory(p) {
  return checkedDirectory(p);
}
async function checkedDirectory(p,walked) {
  checkWindowsPath(p);await checkedNoLinks(p,false,walked);
  const cached=walked?.get(resolve(p));
  const s=cached ?? checkDrive(await lstat(p,{bigint:true})); demand(s.isDirectory() && !linked(s));
  if(process.platform==='win32') {if(!cached) await canonicalEntry(p,s);} else demand(nameKey(await realpath(p))===nameKey(p));
  return {path:p,dev:s.dev,ino:s.ino};
}
export async function still(ids) {
  // One pass checks each Windows component once. No observation survives the
  // pass: the next write, verification or sync starts with fresh checks.
  const walked=process.platform==='win32'?new Map():undefined;
  for(const id of ids) {const current=await checkedDirectory(id.path,walked); demand(sameIdentity(current,id));}
}
/** Removes a folder this call created, only while it is still empty and the same folder; otherwise, or on any failure, it stays. */
async function unmake(made) {try {await still([made]); await rmdir(made.path); await syncDirectory(dirname(made.path));} catch {}}
export async function syncDirectory(p) {
  // Only opening and syncing a verified directory receive the Windows exception.
  // Handle inspection, guard checks, closing and all file syncs still fail closed.
  const before=await directory(p);
  const refused=error=>process.platform==='win32'&&['EPERM','EISDIR','EACCES'].includes(error.code);
  let f;
  try {f=await open(p,constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0));}
  catch(error) {if(!refused(error)) throw error;await still([before]);return;}
  try {
    const held=checkDrive(await f.stat({bigint:true}));
    const current=process.platform==='win32'?await pathHandleStat(p,true):before;
    demand(held.isDirectory()&&sameIdentity(current,held));await still([before]);
    try {await f.sync();} catch(error) {if(!refused(error)) throw error;await still([before]);}
  } finally {await f.close();}
}
export async function exclusive(p,bytes) {
  const f=await openFile(p,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW ?? 0),0o600);
  try {await f.writeFile(bytes); await f.sync();} finally {await f.close();}
}
/** Windows has no portable O_NOFOLLOW. Check every component before and after opening.
 * lstat reports symbolic links and junctions as links; realpath rejects any other redirection.
 * Cloud placeholders with unchanged realpaths are allowed. Unreadable components fail closed. */
export const linked = s => s.isSymbolicLink();
/** A drive refusal is settled before any step: the reply shape admits step only on PARTIAL and UNKNOWN. */
const withoutDriveStep = r => {if(r?.code === 'DRIVE_UNSUPPORTED') delete r.step; return r;};
const unknownInode = ino => ino === 0 || ino === 0n;
export const sameIdentity = (a,b) => [a.dev,a.ino,b.dev,b.ino].every(value=>typeof value==='bigint') && !unknownInode(a.ino) && !unknownInode(b.ino) && a.dev === b.dev && a.ino === b.ino;
/** Alias spellings must name the same entry in the same canonical parent. Both identities here are path stats. */
async function canonicalEntry(p,s) {
  p=resolve(p);
  const canonical=await realpath(p),parent=await realpath(dirname(p));
  demand(nameKey(dirname(canonical))===nameKey(parent));
  if(nameKey(canonical)!==nameKey(resolve(p))) {
    const target=checkDrive(await lstat(canonical,{bigint:true}));
    demand(!linked(target)&&sameIdentity(s,target));
  }
}
export async function noLinks(p,missingLeaf=false) {return checkedNoLinks(p,missingLeaf);}
async function checkedNoLinks(p,missingLeaf=false,walked) {
  if(process.platform !== 'win32') return;
  p=resolve(p);
  const chain=[];for(let q=p;;q=dirname(q)) {chain.push(q);if(dirname(q)===q) break;}
  for(const q of chain.reverse()) {
    const cached=walked?.get(q);
    if(cached) {demand(q===p || cached.isDirectory());continue;}
    const s=await stat(q);
    if(q===p && !s && missingLeaf) continue;
    demand(s && !linked(s) && (q===p || s.isDirectory()));
    await canonicalEntry(q,s);
    walked?.set(q,s);
  }
}
function handleIdentity(s) {
  checkDrive(s);
  demand(typeof s.dev==='bigint'&&typeof s.ino==='bigint'&&s.dev!==0n&&s.ino!==0n);
  return s;
}
/** Windows path identities come from a read-only handle, never the name-based stat's volume serial.
 * The path metadata and component checks remain mandatory before and after opening. */
async function pathHandleStat(p,folder=false) {
  const valid=s=>{checkDrive(s);demand(typeof s.ino==='bigint'&&s.ino!==0n&&!linked(s)&&(folder?s.isDirectory():s.isFile()&&Number(s.nlink)===1));};
  await noLinks(p);valid(await lstat(p,{bigint:true}));
  const f=await open(p,constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0));
  try {
    const held=handleIdentity(await f.stat({bigint:true}));valid(held);
    await noLinks(p);valid(await lstat(p,{bigint:true}));
    return held;
  } finally {await f.close();}
}
async function regularStat(p) {demand(!isOsNoise(basename(p)));await noLinks(p);const s=checkDrive(await lstat(p,{bigint:true})); demand(s.isFile() && !linked(s) && Number(s.nlink) === 1); return process.platform==='win32'?pathHandleStat(p):s;}
async function openFile(p,flags,mode) {
  if(flags&constants.O_CREAT) demand(!isOsNoise(basename(p)));
  checkWindowsPath(p);await noLinks(p,Boolean(flags & constants.O_CREAT));
  let before=await stat(p);if(before) {demand(before.isFile() && !linked(before) && Number(before.nlink) === 1);if(process.platform==='win32') before=await regularStat(p);}
  const f=await open(p,flags,mode);
  try {
    const held=checkDrive(await f.stat({bigint:true})),after=await regularStat(p);
    if(process.platform==='win32') handleIdentity(held);
    demand(held.isFile() && Number(held.nlink)===1 && sameIdentity(held,after) && (!before || sameIdentity(before,held)));
    return f;
  } catch(error) {await f.close();throw error;}
}
export async function regular(p) {const f=await openFile(p,constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0));try {return await f.readFile();} finally {await f.close();}}
export async function readRecord(p) {return JSON.parse((await regular(p)).toString('utf8'));}
/** Deepest [ or { nesting outside strings; scanned before parsing so that both runtimes refuse alike. */
function depth(s) {
  let d=0, max=0, quoted=false;
  for (let i=0;i<s.length;i++) {
    const ch=s[i];
    if (quoted) {if (ch === '\\') i++; else if (ch === '"') quoted=false;}
    else if (ch === '"') quoted=true;
    else if (ch === '[' || ch === '{') max=Math.max(max,++d);
    else if (ch === ']' || ch === '}') d--;
  }
  return max;
}
/** Legacy markers only. readRecord reads files the basis wrote itself; an older marker comes from older software or a hand,
 * so parser leniency would decide the reply. Only strict UTF-8 without a byte order mark, no NaN or Infinity, no run of more
 * than 4,300 digits (Python's default integer limit) and nesting of at most 512 is read, identically in both runtimes. */
function legacyRecord(bytes) {
  demand(!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf));
  const s=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  demand(!/[0-9]{4301}/.test(s) && depth(s) <= 512);
  return JSON.parse(s);
}
export function validRecord(r,c,complete) {
  demand(object(r) && r.format === 'init-workspace-basis-1' && r.service === c.service && text(r.version) && typeof r.extension === 'string' && EXTENSION.test(r.extension));
  demand(pathFree(r));
  demand(['local','box'].includes(r.mode) && opaque(r.workspace) && typeof r.createdAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(r.createdAt) && Number.isFinite(Date.parse(r.createdAt)) && new Date(r.createdAt).toISOString() === r.createdAt);
  if (complete) {
    demand(object(r.layout));
    // Installed records contain hashes instead of package source locations.
    validateLayout({...r.layout, files:r.layout.files.map(f=>({...f,source:'recorded'}))},c.marker,c.markers);
    demand(r.layout.files.every(f=>/^[a-f0-9]{64}$/.test(f.sha256)));
  }
  return r;
}
/** Last stage evidenced on disk for a reservation without a marker; verification is not recorded, so never 'before-marker'. */
async function progress(root,c) {
  for(const p of c.layout.folders) {try {await directory(join(root,p));} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return 'reserved';}}
  let n=0; for(const f of c.layout.files) {try {await regularStat(join(root,f.path));n++;} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;}}
  return n ? 'files:'+n : 'folders';
}
const creationFolders = c => [...c.layout.folders].sort((a,b)=>a.split('/').length-b.split('/').length || Buffer.compare(Buffer.from(a),Buffer.from(b)));
/** A reservation and an exact creation prefix prove only this local version's interrupted installation.
 * No links are followed, and no observation here authorises a write without a fresh yes and a second proof. */
async function resumeProof(root,c,allowed) {
  demand(c.mode==='local' && within(root,allowed));
  const guards=[await directory(dirname(root)),await directory(root)];
  demand(!await stat(join(root,c.marker)) && !await overlap(root,c));
  const bytes=await regular(join(root,RESERVATION)), record=validRecord(JSON.parse(bytes.toString('utf8')),c,false);
  const candidate=Object.fromEntries(['format','service','version','extension','mode','workspace','createdAt'].map(k=>[k,record[k]]));
  demand(bytes.equals(Buffer.from(JSON.stringify(candidate)+'\n')));
  demand(['service','version','extension','mode'].every(k=>record[k]===c[k]));
  demand(/^workspace:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(record.workspace));
  const sources=await Promise.all(c.layout.files.map(f=>regular(f.source))), folders=new Set(), files=new Set();
  const declaredFolders=new Set(c.layout.folders), declaredFiles=new Map(c.layout.files.map((f,i)=>[f.path,i]));
  async function walk(folder,prefix='') {
    for(const entry of await readdir(folder)) {
      const rel=prefix+entry, path=join(root,rel), s=await stat(path);
      demand(s && !linked(s));
      if(rel===RESERVATION) {demand(bytes.equals(await regular(path)));}
      else if(declaredFolders.has(rel)) {guards.push(await directory(path));folders.add(rel);await walk(path,rel+'/');}
      else if(declaredFiles.has(rel)) {demand(sources[declaredFiles.get(rel)].equals(await regular(path)));files.add(rel);}
      else {demand(isOsNoise(entry) && s.isFile() && Number(s.nlink)===1 && sameIdentity(s,s));await noLinks(path);if(process.platform==='win32') await pathHandleStat(path);}
    }
  }
  await walk(root);
  const prefix=(order,present)=>order.every((p,i)=>present.has(p)===(i<present.size));
  demand(prefix(creationFolders(c),folders) && prefix(c.layout.files.map(f=>f.path),files));
  demand(!files.size || folders.size===c.layout.folders.length);
  await still(guards);
  return {record:candidate,bytes,sources,guards,folders,files};
}
/** The configuring service's declared legacy marker paths; they join its own markers in the overlap scan. */
function legacyMarkers(c) {return (c.legacy ?? []).filter(e=>e.kind === 'marker').map(e=>({service:c.service,path:e.path,own:true}));}
async function overlap(root,c) {
  // Ancestors and the entire bounded descendant tree; a limit refuses inspection.
  const markers=[...c.markers,...legacyMarkers(c)], atRoot=m=>m.service === c.service && (m.own || m.path === c.marker);
  for(let p=root;;p=dirname(p)) {
    for(const m of markers) if (await stat(join(p,m.path)) && !(p === root && atRoot(m))) return m.service === c.service ? 'WORKSPACE_OVERLAP' : 'SERVICE_OVERLAP';
    if(dirname(p) === p) break;
  }
  if (!await stat(root)) return;
  const queue=[root]; let visited=0;
  for (const p of queue) {
    if(++visited > (c.inspectionLimit ?? 10000)) throw new Error('Inspection limit');
    if (p !== root) for(const m of markers) if(await stat(join(p,m.path))) return m.service === c.service ? 'WORKSPACE_OVERLAP' : 'SERVICE_OVERLAP';
    if(process.platform==='win32') await directory(p);
    for(const e of await readdir(p,{withFileTypes:true})) {
      if(e.isSymbolicLink() || (process.platform==='win32' && linked(await lstat(join(p,e.name))))) continue;
      if(e.isDirectory()) queue.push(join(p,e.name));
    }
  }
}
/** The workspace a refusal speaks of: a readable current marker's ref, else the ref of a recognised declared legacy form, else null. Read-only. */
export async function knownRef(root,c,provenance) {
  try {const record=validRecord(await readRecord(join(root,c.marker)),c,true); if(provenance) provenance.recordedMode=record.mode; return record.workspace;} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;}
  const legacy=await recognise(root,c,provenance); return legacy ? 'legacy:'+legacy.id : null;
}
/** Read-only recognition of a declared legacy form, in declared order. Anything unreadable is no match; only a recognised marker's mode reaches a reply. */
async function recognise(root,c,provenance) {for (const e of c.legacy ?? []) if (await matches(root,c,e,provenance)) return e;}
async function matches(root,c,e,provenance) {
  try {
    if (e.kind === 'marker') {
      // Every folder on the way must be a real folder inside the root: a linked folder could lead outside it.
      for (const a of ancestors(e.path)) await directory(join(root,a));
      const record=legacyRecord(await regular(join(root,e.path)));
      if(!carries(record,e.fields)) return false;
      if(provenance) provenance.recordedMode=['local','box'].includes(record.mode)?record.mode:null;
      return true;
    }
    for (const p of e.folders) await directory(join(root,p));
    // A required file follows the legacy marker rule; with fields it must decode strictly and carry them. Nothing read reaches a reply.
    for (const f of e.requiredFiles ?? []) {
      for (const a of ancestors(f.path)) await directory(join(root,a));
      if (f.fields === undefined) await regularStat(join(root,f.path)); else demand(carries(legacyRecord(await regular(join(root,f.path))),f.fields));
    }
    // Other content anywhere does not prevent a match; nothing may sit at the current marker path, the reservation path or another service's marker path.
    for (const m of c.markers) if (m.service !== c.service && await stat(join(root,m.path))) return false;
    const matched=!await stat(join(root,c.marker)) && !await stat(join(root,RESERVATION));
    if(matched && provenance) provenance.recordedMode=null;
    return matched;
  } catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return false;}
}

// Resolve the existing ancestor too: the state folder and its parent may not yet exist.
async function canonicalLocation(path) {
  const paths=pathStyle(path),tail=[];
  for(;;) {
    try {return paths.resolve(await realpath(path),...tail);}
    catch(error) {
      if(!['ENOENT','ENOTDIR'].includes(error.code)) throw error;
      const parent=paths.dirname(path);if(parent===path) throw error;
      tail.unshift(path.slice(parent.length).replace(/^[\\/]/,''));path=parent;
    }
  }
}
async function checkStateLocation(stateDir) {
  if(process.platform!=='win32' || !absolute(stateDir)) return;
  try {
    const state=await canonicalLocation(stateDir),home=process.env.USERPROFILE||homedir();
    checkWindowsPath(home);demand(absolute(home));
    const profile=await realpath(home);checkWindowsPath(profile);demand(absolute(profile));
    const paths=pathStyle(profile),roots=[paths.resolve(profile,'AppData'),...['LOCALAPPDATA','APPDATA'].filter(key=>Object.hasOwn(process.env,key)).map(key=>process.env[key])];
    for(const root of roots) {
      checkWindowsPath(root);demand(absolute(root));const appData=await canonicalLocation(root);
      if(nameKey(state)===nameKey(appData)||within(state,appData))
        throw Object.assign(new Error('STATE_UNDER_APPDATA'),{code:'STATE_UNDER_APPDATA'});
    }
  } catch(error) {
    if(error.code==='STATE_UNDER_APPDATA') throw error;
    throw Object.assign(new Error('State location could not be checked',{cause:error}),{code:'STATE_LOCATION_INVALID'});
  }
}

async function checkConfiguredDrives(c) {
  if(process.platform!=='win32') return;
  await checkStateLocation(c.stateDir);
  for(const location of [c.allowedRoot,c.stateDir]) {
    if(!absolute(location)) continue;
    try {let p=location;while(!await stat(p) && dirname(p)!==p) p=dirname(p);}
    catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;}
  }
  if(pointing(c)) {
    // Existing state lines must be readable on this drive before any root or workspace write.
    try {await readStateLine(join(c.stateDir,'allowed-root'));} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;}
    const allowed=await effectiveRoot(c);
    if(absolute(allowed)) {
      try {await readStateLine(await pointerFile(c.stateDir,allowed));} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;}
    }
  }
}

export async function initWorkspace(config, request = {}, {afterStep, askHost} = {}) {
  const c=object(config)?config:{}; let root, record, legacy, known=null, writing=false, reserved=false, validated=false, stage='reserved', filesDone=0, allowed=absolute(c.allowedRoot)?c.allowedRoot:null, previous=false; const created=[], provenance={};
  const safeText=v=>text(v)&&pathFree(v)?v:'';
  const reply=(...a)=>withoutDriveStep(reply0(...a)), reply0=(ok,code,extra={})=>({ok,service:safeText(c.service),version:safeText(record?.version ?? c.version),extension:safeText(record?.extension ?? c.extension),contractVersion:'0.0.4',mode:['local','box'].includes(c.mode)?c.mode:null,...languageContext(c),...provenance,
    ...(c.mode === 'local' ? {allowedRoot:allowed} : {}),
    workspace:{ref:legacy ? 'legacy:'+legacy.id : record?.workspace ?? known,...(c.mode === 'local' && root ? {path:root}:{})},created:[...created],alreadyInitialised:false,legacy:legacy !== undefined,scopes:legacy ? legacy.scopes : record?.layout?.scopes ?? (validated?c.layout.scopes:[]),...(code?{code,...messageFor(c,code)}:{}),
    // A refusal wrote nothing; only a failure after the first write began leaves the effect unknown.
    ...(ok?{}:{effect:writing?'unknown':'none'}),...extra});
  try {validateConfig(c);validated=true;} catch(error) {return reply(false,failureCode(error,'LAYOUT_INVALID'),failureDetail(error,c));}
  try {await checkConfiguredDrives(c);if(c.mode === 'local') allowed=await effectiveRoot(c);}
  catch(error) {return reply(false,failureCode(error,'DRIVE_UNSUPPORTED'),failureDetail(error,c));}
  if(!object(request)) return reply(false,'LOCATION_INVALID');
  if(Object.hasOwn(request,'root') && (c.mode === 'box' || Object.hasOwn(request,'location'))) return reply(false,'INVALID_INPUT');
  if(c.mode === 'box' && Object.hasOwn(request,'location')) return reply(false,'LOCATION_NOT_ALLOWED_IN_BOX');
  if(c.mode === 'local' && Object.hasOwn(request,'root')) {
    // A root that does not yet exist is accepted only as the proposed root under a real parent folder; the yes then creates that one folder.
    let chosen, create=false;
    try {
      checkWindowsPath(request.root);demand(absolute(request.root)&&!isOsNoise(basename(request.root)));
      if(!await stat(request.root) && nameKey(request.root) === nameKey(await proposedRoot(c))) {await directory(dirname(request.root)); chosen=await proposedRoot(c); create=true;}
      else {await directory(request.root); chosen=(await realpath(request.root)).normalize('NFC');}
      demand(!/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(chosen));
      demand(await chosenRootAllowed(chosen));
    } catch(error) {return reply(false,failureCode(error,'ROOT_INVALID'),failureDetail(error,c));}
    if(c.stateDir === undefined) return reply(false,'LAYOUT_INVALID');
    let made;
    try {
      const yes=await confirmation(c,chosen,request.confirm,askHost,{path:chosen,purpose:'root'},rootTokens);
      if(!yes.confirmedBy) return reply(false,yes.code,yes.confirmation ? {confirmation:yes.confirmation} : {});
      writing=true;
      // Exclusive, without following a link: a folder that appeared since the inspection is not taken over.
      if(create) {await mkdir(chosen,{mode:0o700}); made=await directory(chosen); if(process.platform !== 'win32') await chmod(chosen,0o700); await still([made]); await syncDirectory(dirname(chosen)); await afterStep?.('root');}
      await writeStateLine(c.stateDir,join(c.stateDir,'allowed-root'),chosen); allowed=chosen;
      return reply(true,undefined,{rootChosen:true,confirmedBy:yes.confirmedBy});
    } catch(error) {
      // A root this call created but could not remember does not stay behind, unless it is no longer empty or no longer the same folder.
      if(made) await unmake(made);
      return reply(false,failureCode(error,'UNKNOWN'),{step:'inspection',...failureDetail(error,c)});
    }
  }
  if(c.mode === 'local' && !allowed) {
    const proposed=await proposedRoot(c);
    try {checkWindowsPath(proposed);} catch(error) {return reply(false,failureCode(error,'ROOT_INVALID'),failureDetail(error,c));}
    return reply(false,'ROOT_REQUIRED',{proposal:{root:proposed},...(askHost ? {} : {confirmation:issue(c,proposed,rootTokens)})});
  }
  const location=c.mode === 'local' ? request.location : c.boxRoot;
  if(!text(location)) {
    if(c.mode === 'local' && !Object.hasOwn(request,'location')) {
      const proposed=join(allowed,c.workspaceName ?? c.rootName ?? 'Workspace').normalize('NFC');
      try {checkWorkspacePaths(c,proposed);} catch(error) {return reply(false,failureCode(error,'LOCATION_INVALID'),failureDetail(error,c));}
      return reply(false,'LOCATION_REQUIRED',{proposal:{path:proposed},...(askHost ? {} : {confirmation:issue(c,proposed)})});
    }
    return reply(false,c.mode === 'local' ? 'LOCATION_REQUIRED':'LOCATION_INVALID');
  }
  try {
    checkWorkspacePaths(c,location);demand(absolute(location)); root=location;
    await directory(dirname(root));
    if(await stat(root)) await directory(root);
    if(c.mode === 'local') {
      await directory(allowed);
      if(!within(root,allowed)) {previous=await previousWorkspace(c,root); demand(previous);}
    }
  } catch(error) {root=undefined;return reply(false,failureCode(error,'LOCATION_INVALID'),failureDetail(error,c));}
  // The inspection below is read-only, so a reply that writes nothing needs no confirmation; only a write asks for it: a creation, or a recognised workspace's pointer.
  try {
    let resumed, confirmedBy;
    const exists=await stat(root);
    // Check ancestors even when the workspace leaf does not yet exist.
    const conflict=await overlap(root,c);
    if(conflict) {known=await knownRef(root,c,conflict==='WORKSPACE_OVERLAP'?provenance:undefined); return reply(false,conflict);}
    let unreadable=false;
    if(exists && await stat(join(root,c.marker))) {
      try {record=validRecord(await readRecord(join(root,c.marker)),c,true);provenance.recordedMode=record.mode;} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;unreadable=true;}
      if(!unreadable) {
        try {
          const reservation=validRecord(await readRecord(join(root,RESERVATION)),c,false);
          demand(reservation.workspace === record.workspace && reservation.mode === record.mode);
        } catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return reply(false,'UNKNOWN',{step:'reservation'});}
        if(c.mode === 'local' && record.mode === 'box') return reply(false,'MODE_MISMATCH');
        for(const p of record.layout.folders) {try {await directory(join(root,p));} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return reply(false,'PARTIAL',{step:'installed'});}}
        // Recorded files are provenance, not a completeness check: the service updates them under its own rule (INIT-SPEC point 10).
        return reply(true,undefined,{alreadyInitialised:true,...(pointing(c) ? (previous ? {pointer:'not-written'} : await rememberOnYes({...c,allowedRoot:allowed},root,request.confirm,askHost,c)) : {})});
      }
      // An unreadable current marker beside a reservation is unknown; alone, it may be a declared legacy form.
      if(await stat(join(root,RESERVATION))) return reply(false,'UNKNOWN',{step:'marker'});
    }
    if(exists && await stat(join(root,RESERVATION))) {
      try {record=validRecord(await readRecord(join(root,RESERVATION)),c,false);} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return reply(false,'UNKNOWN',{step:'reservation'});}
      const step=await progress(root,c);
      if(c.mode!=='local' || previous) return reply(false,'PARTIAL',{step});
      try {
        const proof=await resumeProof(root,c,allowed);
        const yes=await confirmation(c,root,request.confirm,askHost,{path:root,purpose:'resume'},resumeTokens);
        if(!yes.confirmedBy) return reply(false,'PARTIAL',{step,...(yes.confirmation?{confirmation:yes.confirmation}:{})});
        await still(proof.guards);
        resumed=await resumeProof(root,c,allowed);demand(resumed.bytes.equals(proof.bytes));
        confirmedBy=yes.confirmedBy;record=resumed.record;stage=step;
      } catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return reply(false,'PARTIAL',{step});}
    }
    if(!resumed && exists && await hasForeignContent(root)) {
      // A recognised legacy form is reported as already initialised and never written to.
      legacy=await recognise(root,c,provenance);
      if(legacy) return reply(true,undefined,{alreadyInitialised:true});
      return unreadable ? reply(false,'UNKNOWN',{step:'marker'}) : reply(false,'FOREIGN_FOLDER');
    }
    if(previous) return reply(false,'LOCATION_INVALID');
    // Confirmation is the teacher's explicit yes, enforced here: the host's answer, or a token this process issued for this root. A bare true never creates.
    if(!resumed && c.mode === 'local') {
      const yes=await confirmation(c,root,request.confirm,askHost,{path:root});
      if(!yes.confirmedBy) return reply(false,yes.code,yes.confirmation ? {confirmation:yes.confirmation} : {});
      confirmedBy=yes.confirmedBy;
    }
    // Read and verify every source before creating even the reservation.
    let sources;
    try {sources=resumed?.sources ?? await Promise.all(c.layout.files.map(f=>regular(f.source)));} catch(error) {return reply(false,failureCode(error,'LAYOUT_INVALID'),failureDetail(error,c));}
    const guards=resumed?.guards ?? [await directory(dirname(root))];
    writing=true;
    if(!exists) {await mkdir(root,{mode:0o700});}
    if(!resumed) {
      guards.push(await directory(root));
      const candidate={format:'init-workspace-basis-1',service:c.service,version:c.version,extension:c.extension,mode:c.mode,workspace:'workspace:'+randomUUID(),createdAt:new Date().toISOString()};
      await still(guards); await exclusive(join(root,RESERVATION),JSON.stringify(candidate)+'\n'); record=candidate; reserved=true; created.push(RESERVATION); if(!c.layout.folders.length) stage='folders'; await syncDirectory(root); await afterStep?.('reserved');
    } else {reserved=true;filesDone=resumed.files.size;}
    let foldersDone=resumed?.folders.size ?? 0;
    for(const p of creationFolders(c)) {
      if(resumed?.folders.has(p)) continue;
      await still(guards); await mkdir(join(root,p),{mode:0o700}); guards.push(await directory(join(root,p))); created.push(p); if(++foldersDone === c.layout.folders.length) stage='folders'; await afterStep?.('folder:'+p);
    }
    for(const [i,f] of c.layout.files.entries()) {if(resumed?.files.has(f.path)) continue;await still(guards);await exclusive(join(root,f.path),sources[i]);created.push(f.path);stage='files:'+(++filesDone);await afterStep?.('file:'+f.path);}
    for(const [i,f] of c.layout.files.entries()) {await still(guards);demand(digest(await regular(join(root,f.path))) === digest(sources[i]));}
    record.layout={folders:[...c.layout.folders],files:c.layout.files.map((f,i)=>({path:f.path,sha256:digest(sources[i])})),scopes:structuredClone(c.layout.scopes),components:structuredClone(c.layout.components)};
    for(const g of [...guards].reverse()) await syncDirectory(g.path);
    stage='before-marker'; await afterStep?.('verified'); await still(guards);
    await exclusive(join(root,c.marker),JSON.stringify(record)+'\n'); created.push(c.marker); provenance.recordedMode=record.mode;
    await syncDirectory(dirname(join(root,c.marker))); await syncDirectory(root); await syncDirectory(dirname(root)); await afterStep?.('marker');
    return reply(true,undefined,{...(confirmedBy ? {confirmedBy} : {}),...(pointing(c) ? await rememberRoot({...c,allowedRoot:allowed},root) : {})});
  } catch(error) {return reply(false,failureCode(error,reserved ? 'PARTIAL':'UNKNOWN'),{step:reserved ? stage:'inspection',...failureDetail(error,c)});}
}

export async function describeWorkspace(config, request = {}) {
  const c=object(config)?config:{}; let ref=null, allowed; const provenance={};
  // A refusal names the workspace it speaks of in describe's own form: the opaque ref, or null where none is known; never a path. It writes nothing.
  const failure=(...a)=>withoutDriveStep(failure0(...a)), failure0=(code,step,extra={})=>({ok:false,contractVersion:'0.0.4',service:text(c.service)&&pathFree(c.service)?c.service:'',version:text(c.version)&&pathFree(c.version)?c.version:'',extension:text(c.extension)&&pathFree(c.extension)?c.extension:'',mode:['local','box'].includes(c.mode)?c.mode:null,...languageContext(c),...provenance,
    workspace:ref,legacy:false,scopes:[],components:[],code,...messageFor(c,code),effect:'none',...(step?{step}:{}),...extra});
  try {validateConfig(c);} catch(error) {return failure(failureCode(error,'LAYOUT_INVALID'),undefined,failureDetail(error,c));}
  try {await checkConfiguredDrives(c);if(c.mode === 'local') allowed=await effectiveRoot(c);}
  catch(error) {return failure(failureCode(error,'DRIVE_UNSUPPORTED'),undefined,failureDetail(error,c));}
  if(!object(request)) return failure('LOCATION_INVALID');
  if(c.mode==='box' && Object.hasOwn(request,'location')) return failure('LOCATION_NOT_ALLOWED_IN_BOX');
  const root=c.mode==='local'?request.location:c.boxRoot;
  try {
    checkWorkspacePaths(c,root);demand(absolute(root));
    await directory(dirname(root)); if(await stat(root)) await directory(root);
    if(c.mode==='local') {
      await directory(allowed);
      demand(within(root,allowed) || await previousWorkspace(c,root));
    }
  } catch(error) {return failure(failureCode(error,'LOCATION_INVALID'),undefined,failureDetail(error,c));}
  try {
    // The same bounded overlap scan as init, before anything is recognised.
    const conflict=await overlap(root,c);
    if(conflict) {ref=await knownRef(root,c,conflict==='WORKSPACE_OVERLAP'?provenance:undefined); return failure(conflict);}
    let unreadable=false;
    if(await stat(join(root,c.marker))) {
      let record; try {record=validRecord(await readRecord(join(root,c.marker)),c,true);provenance.recordedMode=record.mode;} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;unreadable=true;}
      if(!unreadable) {
        ref=record.workspace;
        try {const reservation=validRecord(await readRecord(join(root,RESERVATION)),c,false);
          demand(reservation.workspace===record.workspace && reservation.mode===record.mode);} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return failure('UNKNOWN','reservation');}
        if(c.mode==='local' && record.mode==='box') return failure('MODE_MISMATCH');
        for(const folder of record.layout.folders) {try {await directory(join(root,folder));}catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return failure('PARTIAL','installed');}}
        // Recorded files are provenance, not a completeness check: the service updates them under its own rule (INIT-SPEC point 10).
        return {ok:true,contractVersion:'0.0.4',service:record.service,version:record.version,extension:record.extension,mode:c.mode,...languageContext(c),...provenance,workspace:record.workspace,legacy:false,
          scopes:record.layout.scopes,components:record.layout.components};
      }
      if(await stat(join(root,RESERVATION))) return failure('UNKNOWN','marker');
    } else if(await stat(join(root,RESERVATION))) {
      // As init does, a partial workspace is named by its reservation's ref.
      try {ref=validRecord(await readRecord(join(root,RESERVATION)),c,false).workspace;} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return failure('UNKNOWN','reservation');}
      return failure('PARTIAL',await progress(root,c));
    }
    // A declared legacy form is reported from its declaration; the workspace is never written to.
    const legacy=await recognise(root,c,provenance);
    if(legacy) return {ok:true,contractVersion:'0.0.4',service:c.service,version:c.version,extension:c.extension,mode:c.mode,...languageContext(c),...provenance,workspace:'legacy:'+legacy.id,legacy:true,
      scopes:legacy.scopes,components:legacy.components ?? []};
    return unreadable ? failure('UNKNOWN','marker') : failure('NOT_INITIALISED');
  } catch(error) {return failure(failureCode(error,'UNKNOWN'),'inspection',failureDetail(error,c));}
}

/** Amend validated JSON source, retaining every token outside the effective folders array. */
function appendInbox(source,inbox) {
  const tokens=[...source.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\]:,]|[^\s{}\[\]:,]+/g)];
  function endValue(start) {
    if(!['{','['].includes(tokens[start][0])) return start+1;
    let depth=0;
    for(let i=start;i<tokens.length;i++) {
      if(['{','['].includes(tokens[i][0])) depth++;
      if(['}',']'].includes(tokens[i][0]) && --depth===0) return i+1;
    }
    demand(false);
  }
  function member(start,name) {
    demand(tokens[start][0]==='{'); let found;
    for(let i=start+1;tokens[i][0]!=='}';) {
      const key=JSON.parse(tokens[i][0]); demand(tokens[i+1][0]===':');
      const value=i+2, end=endValue(value);
      if(key===name) found=[value,end]; // Native JSON readers use the last duplicate key.
      i=end+(tokens[end][0]===','?1:0);
    }
    demand(found); return found;
  }
  const [layout]=member(0,'layout'), [start,end]=member(layout,'folders');
  demand(tokens[start][0]==='[' && tokens[end-1][0]===']');
  const at=tokens[end-1].index;
  return source.slice(0,at)+(end-start>2?',':'')+JSON.stringify(inbox)+source.slice(at);
}

/** Inbox upgrade runs when called; recognition and safety refusals remain read-only. */
export async function upgradeWorkspace(config, request = {}, {afterStep} = {}) {
  const c=object(config)?config:{}; let root, record, allowed=null, writing=false; const created=[], provenance={};
  const safeText=v=>text(v)&&pathFree(v)?v:'';
  const reply=(...a)=>withoutDriveStep(reply0(...a)), reply0=(ok,code,extra={})=>({ok,service:text(c.service)&&pathFree(c.service)?c.service:'',version:safeText(record?.version ?? c.version),extension:safeText(record?.extension ?? c.extension),contractVersion:'0.0.4',mode:['local','box'].includes(c.mode)?c.mode:null,...languageContext(c),...provenance,
    ...(c.mode==='local'?{allowedRoot:allowed}:{}),workspace:{ref:record?.workspace ?? null,...(c.mode==='local'&&root?{path:root}:{})},created:[...created],alreadyUpgraded:false,
    ...(c.layout?.inbox?{upgrade:{folder:c.layout.inbox}}:{}),...(code?{code,...messageFor(c,code),effect:writing?'unknown':'none'}:{}),...extra});
  try {validateConfig(c); demand(Object.hasOwn(c.layout,'inbox'));} catch(error) {return reply(false,failureCode(error,'LAYOUT_INVALID'),failureDetail(error,c));}
  if(!object(request)) return reply(false,'LOCATION_INVALID');
  if(Object.hasOwn(request,'root')) return reply(false,'INVALID_INPUT');
  try {await checkConfiguredDrives(c);if(c.mode==='local') allowed=await effectiveRoot(c);}
  catch(error) {return reply(false,failureCode(error,'DRIVE_UNSUPPORTED'),failureDetail(error,c));}
  if(c.mode==='box' && Object.hasOwn(request,'location')) return reply(false,'LOCATION_NOT_ALLOWED_IN_BOX');
  root=c.mode==='local'?request.location:c.boxRoot;
  // Upgrade is a write: describe's retained-pointer exemption grants no write authority.
  try {
    checkWorkspacePaths(c,root);demand(absolute(root));
    if(c.mode==='local') {
      await directory(allowed);
      demand(within(root,allowed));
    }
    await directory(dirname(root)); if(await stat(root)) await directory(root);
  } catch(error) {root=undefined;return reply(false,failureCode(error,'LOCATION_INVALID'),failureDetail(error,c));}
  // Describe performs the same current-marker, reservation, overlap, mode and installed-folder checks as init, without writes.
  const inspected=await describeWorkspace(c,request);
  if(Object.hasOwn(inspected,'recordedMode')) provenance.recordedMode=inspected.recordedMode;
  if(!inspected.ok) {
    try {
      let code=inspected.code;
      if(code==='NOT_INITIALISED' && text(root)) {
        try {if(await hasForeignContent(root)) code='FOREIGN_FOLDER';} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;}
      }
      let reason;
      if(code==='PARTIAL' && inspected.step==='installed') {
        try {
          const found=validRecord(await readRecord(join(root,c.marker)),c,true);
          if(found.layout.folders.includes(c.layout.inbox)) {
            try {await directory(join(root,c.layout.inbox));} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;reason='inbox-invalid';}
          }
        } catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;}
      }
      return reply(false,code,{...(code==='DRIVE_UNSUPPORTED' && typeof inspected.message === 'string'?{message:inspected.message}:{}),...(reason?{reason}:{}),...(inspected.step?{step:inspected.step}:{}),workspace:{ref:inspected.workspace,...(c.mode==='local'&&text(root)?{path:root}:{})}});
    } catch(error) {return reply(false,failureCode(error,inspected.code),{...failureDetail(error,c),workspace:{ref:inspected.workspace,...(c.mode==='local'&&text(root)?{path:root}:{})}});}
  }
  if(inspected.legacy) return reply(false,'NOT_INITIALISED');
  try {
    const marker=join(root,c.marker), reservation=join(root,RESERVATION), inbox=join(root,c.layout.inbox);
    const markerBytes=await regular(marker), reservationBytes=await regular(reservation);
    record=validRecord(JSON.parse(markerBytes.toString('utf8')),c,true);
    provenance.recordedMode=record.mode;
    const held=validRecord(JSON.parse(reservationBytes.toString('utf8')),c,false);
    demand(record.workspace===inspected.workspace && held.workspace===record.workspace && held.mode===record.mode);
    demand(!(c.mode==='local' && record.mode==='box'));
    // The recorded component folders remain authoritative for separation, even when the installed configuration has changed.
    demand(record.layout.components.every(component=>component.folder!==c.layout.inbox && !component.folder.startsWith(c.layout.inbox+'/') && !c.layout.inbox.startsWith(component.folder+'/')));
    const guards=[await directory(dirname(root)),await directory(root)];
    for(const folder of new Set([...record.layout.folders,...ancestors(c.marker)])) guards.push(await directory(join(root,folder)));
    const exists=await stat(inbox), recorded=record.layout.folders.some(folder=>entryKey(folder)===entryKey(c.layout.inbox));
    let inboxGuard;
    if(exists) {
      try {inboxGuard=await directory(inbox); if(!recorded) demand(!await hasForeignContent(inbox));} catch(error) {if(error.code==='DRIVE_UNSUPPORTED') throw error;return reply(false,'PARTIAL',{step:'installed',reason:'inbox-invalid'});}
      guards.push(inboxGuard);
    }
    if(recorded) {
      if(!exists) return reply(false,'PARTIAL',{step:'installed',reason:'inbox-invalid'});
      return reply(true,undefined,{alreadyUpgraded:true});
    }
    const amendedText=appendInbox(markerBytes.toString('utf8'),c.layout.inbox);
    const amended=validRecord(JSON.parse(amendedText),c,true);
    await still(guards);
    demand((await regular(marker)).equals(markerBytes) && (await regular(reservation)).equals(reservationBytes));
    // Nothing is adopted if it appeared after inspection, and nothing writes through a link.
    if(!exists) {
      demand(!await stat(inbox)); writing=true; await mkdir(inbox,{mode:0o700}); created.push(c.layout.inbox);
      inboxGuard=await directory(inbox); guards.push(inboxGuard); await syncDirectory(root); await afterStep?.('folder:'+c.layout.inbox);
    }
    await still(guards); demand(!await hasForeignContent(inbox));
    const temporary=temporaryPath(marker);
    writing=true;
    // A failed exclusive create must leave the existing path untouched.
    const f=await openFile(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW ?? 0),0o600);
    try {
      try {await f.writeFile(amendedText); await f.sync();} finally {await f.close();}
      await afterStep?.('before-marker');
      await replaceFile(temporary,marker,async()=>{
        await still(guards);demand(!await hasForeignContent(inbox));
        demand((await regular(marker)).equals(markerBytes) && (await regular(reservation)).equals(reservationBytes));
      }); await syncDirectory(dirname(marker)); await syncDirectory(root); await afterStep?.('marker');
    } catch(error) {await unlink(temporary).catch(()=>{}); throw error;}
    record=amended; return reply(true);
  } catch(error) {return reply(false,failureCode(error,writing?'PARTIAL':'UNKNOWN'),{step:writing?'installed':'inspection',...failureDetail(error,c)});}
}
