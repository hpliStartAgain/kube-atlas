import test from 'node:test';
import assert from 'node:assert/strict';
import {randomId,newAttempt} from '../web/state.js';
test('IDs remain available without secure-context crypto',()=>{
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'crypto');
 try{Object.defineProperty(globalThis,'crypto',{value:undefined,configurable:true});const ids=Array.from({length:1000},()=>randomId());assert.equal(new Set(ids).size,ids.length);for(const id of ids)assert.match(id,/^[a-z0-9-]+$/);assert.match(newAttempt({id:'sample',revision:1}).id,/^a-/)}
 finally{if(descriptor)Object.defineProperty(globalThis,'crypto',descriptor);else delete globalThis.crypto}
});
