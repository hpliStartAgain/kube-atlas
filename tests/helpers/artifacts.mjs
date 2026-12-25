// SPDX-License-Identifier: MIT
import {mkdirSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const args=process.argv.slice(2),at=args.indexOf('--artifacts');
if(at>=0&&(!args[at+1]||args[at+1].startsWith('--')))throw new Error('--artifacts requires an output directory');
const chosen=at>=0?args[at+1]:args.find(a=>a.startsWith('--artifacts='))?.slice(12)||process.env.KUBE_ATLAS_ARTIFACTS;
export const artifacts=chosen?resolve(chosen):mkdtempSync(join(tmpdir(),'kube-atlas-node-'));
mkdirSync(artifacts,{recursive:true});
