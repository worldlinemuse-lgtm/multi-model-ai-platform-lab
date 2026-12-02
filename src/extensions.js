/* Extension registry + manifest + install path (extension orchestrator,
 * 2026-12-02, stages S1+S2). Lab only.
 *
 * An extension is a public GitHub repo with a manifest (mm-extension.json)
 * at its root. The registry is persisted state the lab routes on, so it
 * lives in the workspace entity store (state.extensions), NOT in the audit
 * log (which caps at 500 entries and can be cleared). Every install /
 * remove / enable / disable also writes an audit entry, so the history is
 * there too — the registry is the current truth, the log is the paper
 * trail.
 *
 * Installs are pinned to an exact commit SHA: an update is a new install
 * (re-pin), never a floating branch. The install path fetches the manifest
 * at the pinned commit and validates it before anything is recorded.
 * Nothing here touches the vault, and extension code itself runs only
 * through the agent sandbox (stage S5) — never here.
 */
import {CAPABILITIES,safeName,now} from './core.js';
import {parseGitHubRepoUrl,resolveCommitSha,fetchGitHubTree,fetchGitHubRawText,fetchRepoDefaultBranch} from './github-import.js';

export const EXTENSION_MANIFEST_FILE='mm-extension.json';
export const MAX_EXTENSIONS=100;
// Entry files run in the agent JS sandbox (S5); keep them small enough to
// review at a glance — the same 200 KB bound as a proposed file edit.
export const MAX_EXTENSION_ENTRY_CHARS=200000;
export const EXTENSION_ID_RE=/^[a-z][a-z0-9-]*$/;
export const EXTENSION_REPO_RE=/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const COMMIT_SHA_RE=/^[0-9a-f]{40}$/;
const KNOWN_CAPABILITY_IDS=new Set(CAPABILITIES.map(c=>c[0]));

/* --- Manifest (mm-extension.json) --------------------------------------- */

export function validateManifest(manifest){
 if(!manifest||typeof manifest!=='object'||Array.isArray(manifest))return ['manifest must be a JSON object'];
 const errors=[];
 if(typeof manifest.id!=='string'||!EXTENSION_ID_RE.test(manifest.id)||manifest.id.length>64)
  errors.push('id must be kebab-case (lowercase letters, digits, hyphens), starting with a letter, 64 characters at most');
 if(typeof manifest.name!=='string'||!manifest.name.trim()||manifest.name.length>100)
  errors.push('name must be a non-empty string (100 characters at most)');
 if(typeof manifest.version!=='string'||!manifest.version.trim()||manifest.version.length>40)
  errors.push('version must be a non-empty string (40 characters at most)');
 if(!Array.isArray(manifest.provides)||!manifest.provides.length)
  errors.push('provides must be a non-empty array of capability IDs');
 else{
  const seen=new Set();
  for(const id of manifest.provides){
   if(typeof id!=='string'||!KNOWN_CAPABILITY_IDS.has(id))errors.push(`provides unknown capability ID: ${JSON.stringify(String(id).slice(0,40))}`);
   else if(seen.has(id))errors.push(`provides lists ${id} twice`);
   seen.add(id);
  }
 }
 if(typeof manifest.entry!=='string'||!safeName(manifest.entry))
  errors.push('entry must be a safe repo-relative path to the main JS file');
 if(typeof manifest.description!=='string'||manifest.description.length>500)
  errors.push('description must be a string (500 characters at most)');
 return errors;
}

/* Parses manifest JSON and returns a normalized copy with only the known
 * fields; throws in plain language on bad JSON or a failed validation. */
export function parseManifest(text){
 let value;
 try{value=JSON.parse(text);}catch(e){throw Error(`${EXTENSION_MANIFEST_FILE} is not valid JSON: `+String(e.message).slice(0,160));}
 const errors=validateManifest(value);
 if(errors.length)throw Error(`${EXTENSION_MANIFEST_FILE} is invalid: `+errors.join('; '));
 return {id:value.id,name:value.name,version:value.version,provides:[...value.provides],entry:value.entry,description:value.description};
}

/* --- Registry entries ---------------------------------------------------- */

export function validateExtensionEntry(entry){
 if(!entry||typeof entry!=='object'||Array.isArray(entry))return ['extension entry must be an object'];
 const errors=[];
 if(typeof entry.id!=='string'||!EXTENSION_ID_RE.test(entry.id)||entry.id.length>64)
  errors.push('id must be kebab-case (lowercase letters, digits, hyphens), starting with a letter, 64 characters at most');
 if(typeof entry.repo!=='string'||!EXTENSION_REPO_RE.test(entry.repo)||entry.repo.length>140)
  errors.push('repo must be "owner/name"');
 if(typeof entry.commit!=='string'||!COMMIT_SHA_RE.test(entry.commit))
  errors.push('commit must be a 40-character hex SHA');
 if(!Array.isArray(entry.provides)||!entry.provides.length)
  errors.push('provides must be a non-empty array of capability IDs');
 else{
  const seen=new Set();
  for(const id of entry.provides){
   if(typeof id!=='string'||!KNOWN_CAPABILITY_IDS.has(id))errors.push(`provides unknown capability ID: ${JSON.stringify(String(id).slice(0,40))}`);
   else if(seen.has(id))errors.push(`provides lists ${id} twice`);
   seen.add(id);
  }
 }
 if(entry.installedBy!=='agent'&&entry.installedBy!=='operator')
  errors.push('installedBy must be "agent" or "operator"');
 if(entry.entry!==undefined&&(typeof entry.entry!=='string'||!safeName(entry.entry)))
  errors.push('entry must be a safe repo-relative path to the main JS file');
 if(typeof entry.installedAt!=='string'||!Number.isFinite(Date.parse(entry.installedAt)))
  errors.push('installedAt must be an ISO timestamp');
 if(typeof entry.enabled!=='boolean')errors.push('enabled must be true or false');
 return errors;
}

export function extensionsOf(state){return Array.isArray(state?.extensions)?state.extensions:[];}
export function listExtensions(state){return extensionsOf(state).map(e=>({...e,provides:[...e.provides]}));}
export function getExtension(state,id){return extensionsOf(state).find(e=>e.id===id)||null;}

/* --- Routing (S3) -------------------------------------------------------- */

// Returns the enabled extension that provides a capability, else null.
// Disabling or removing an extension unroutes its capabilities at once:
// there is no cached routing table, only this live read of the registry.
// The returned entry is a copy, so callers cannot mutate the registry.
export function resolveCapability(state,capId){
 if(typeof capId!=='string')return null;
 const found=extensionsOf(state).find(e=>e.enabled&&e.provides.includes(capId));
 return found?{...found,provides:[...found.provides]}:null;
}

export function addExtension(state,entry){
 const errors=validateExtensionEntry(entry);
 if(errors.length)throw Error('Invalid extension entry: '+errors.join('; '));
 if(getExtension(state,entry.id))throw Error(`An extension named "${entry.id}" is already installed. Remove it first to reinstall.`);
 if(extensionsOf(state).length>=MAX_EXTENSIONS)throw Error(`Too many extensions installed (${MAX_EXTENSIONS} at most). Remove one first.`);
 state.extensions=[...extensionsOf(state),{...entry,provides:[...entry.provides]}];
 return state.extensions;
}

export function removeExtension(state,id){
 const list=extensionsOf(state);
 if(!list.some(e=>e.id===id))throw Error(`No installed extension named "${id}".`);
 state.extensions=list.filter(e=>e.id!==id);
 return state.extensions;
}

export function setExtensionEnabled(state,id,enabled){
 const list=extensionsOf(state);
 if(!list.some(e=>e.id===id))throw Error(`No installed extension named "${id}".`);
 state.extensions=list.map(e=>e.id===id?{...e,enabled:!!enabled}:e);
 return state.extensions;
}

/* --- Install path (S2) --------------------------------------------------- */

// Fetches the manifest at the pinned commit and validates it; returns the
// preview the approval box shows (repo + commit + manifest). No state
// change. The commit is immutable, so the preview cannot go stale: the
// apply step installs exactly this commit.
export async function previewExtensionInstall(repoUrl,{fetchImpl=fetch}={}){
 const parsed=parseGitHubRepoUrl(repoUrl);
 if(parsed.subpath)throw Error('Install from the repo root link — extensions live at the root of a repo, not in a subfolder.');
 const ref=parsed.branch||await fetchRepoDefaultBranch(fetchImpl,parsed.owner,parsed.repo);
 const commit=await resolveCommitSha(fetchImpl,parsed.owner,parsed.repo,ref);
 const tree=await fetchGitHubTree(fetchImpl,parsed.owner,parsed.repo,commit);
 const paths=new Set((tree?.tree||[]).filter(e=>e?.type==='blob').map(e=>e.path));
 if(!paths.has(EXTENSION_MANIFEST_FILE))throw Error(`This repo has no ${EXTENSION_MANIFEST_FILE} at its root, so it cannot be installed as an extension.`);
 const manifest=parseManifest(await fetchGitHubRawText(fetchImpl,parsed.owner,parsed.repo,commit,EXTENSION_MANIFEST_FILE));
 if(!paths.has(manifest.entry))throw Error(`The manifest names entry "${manifest.entry}", but that file is not in the repo at this commit.`);
 return {repo:`${parsed.owner}/${parsed.repo}`,commit,manifest};
}

// Records a previewed install in the registry and writes the audit entry.
// The only race is a duplicate id installed since the preview; addExtension
// throws on that, so a preview can never silently overwrite an install.
export function applyExtensionInstall(state,preview,{installedBy,audit}={}){
 if(installedBy!=='agent'&&installedBy!=='operator')throw Error('installedBy must be "agent" or "operator".');
 const entry={id:preview.manifest.id,repo:preview.repo,commit:preview.commit,provides:[...preview.manifest.provides],entry:preview.manifest.entry,installedBy,installedAt:now(),enabled:true};
 addExtension(state,entry);
 audit?.('extension-install','extensions','installed',null);
 return entry;
}

// Full install in one call (operator entry point, and the agent path when
// no preview was shown): preview, then apply. installedBy is 'agent' or
// 'operator'; audit is ctx.audit.
export async function installExtension(state,{repoUrl,installedBy,fetchImpl=fetch,audit}={}){
 const preview=await previewExtensionInstall(repoUrl,{fetchImpl});
 return applyExtensionInstall(state,preview,{installedBy,audit});
}

/* --- Agent tool exposure (S5) -------------------------------------------- */

// Fetches the entry file of an installed, enabled extension at its pinned
// commit, ready to run in the agent JS sandbox. The entry path comes from
// the registry when the install recorded one (S5 installs do); pre-S5
// installs have none, so the manifest is re-fetched at the same pinned
// commit — immutable, so it cannot name a different entry than the one
// that was reviewed at install time. Throws in plain language when the
// extension is missing, disabled, or its entry is too large to run.
export async function fetchExtensionEntry(state,id,{fetchImpl=fetch}={}){
 const ext=getExtension(state,id);
 if(!ext)throw Error(`No installed extension named "${id}". Install it first, or check the Extensions view for the installed ids.`);
 if(!ext.enabled)throw Error(`Extension "${id}" is installed but disabled. Enable it in the Extensions view first.`);
 let entryPath=ext.entry;
 if(!entryPath){
  const [owner,repo]=ext.repo.split('/');
  const manifest=parseManifest(await fetchGitHubRawText(fetchImpl,owner,repo,ext.commit,EXTENSION_MANIFEST_FILE));
  entryPath=manifest.entry;
 }
 const [owner,repo]=ext.repo.split('/');
 const code=await fetchGitHubRawText(fetchImpl,owner,repo,ext.commit,entryPath);
 if(code.length>MAX_EXTENSION_ENTRY_CHARS)throw Error(`Extension "${id}" entry is ${code.length} characters — over the ${MAX_EXTENSION_ENTRY_CHARS}-character limit for an extension entry.`);
 return {id:ext.id,entry:entryPath,code};
}
