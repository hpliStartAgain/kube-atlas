// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {splitCommands} from '../web/ui/commands.js';
const item=JSON.parse(await readFile(new URL('../web/data/items/oom-restart.json',import.meta.url)));
test('pasted investigation and repair each preserve the three original commands',()=>{
 const config=item.probes.find(p=>p.id==='config')??item.probes.find(p=>p.command.includes('WORKER_CONCURRENCY'));
 const investigation=splitCommands(config.command);assert.equal(investigation.length,3);assert.match(investigation[0],/^kubectl/);assert.match(investigation[1],/^git/);assert.match(investigation[2],/^promtool/);
 const fixes=splitCommands(item.fixes.find(f=>f.correct).command);assert.equal(fixes.length,3);assert.match(fixes[0],/patch configmap/);assert.match(fixes[1],/scale deployment/);assert.match(fixes[2],/rollout restart/);
});
test('quotes, balanced JSON, backslash continuation, heredocs and comments retain command boundaries',()=>{
 assert.deepEqual(splitCommands('# before\nkubectl get pods\n# between\nkubectl get svc # after'),['kubectl get pods','kubectl get svc']);
 assert.deepEqual(splitCommands("kubectl patch svc web -p '{\n\"spec\":{\"selector\":{\"app\":\"web\"}}\n}'\nkubectl get pods"),["kubectl patch svc web -p '{\n\"spec\":{\"selector\":{\"app\":\"web\"}}\n}'",'kubectl get pods']);
 assert.deepEqual(splitCommands('kubectl get pods \\\n -n media'),['kubectl get pods  -n media']);
 assert.deepEqual(splitCommands('printf "a\\\nb"'),['printf "ab"']);
 assert.deepEqual(splitCommands("kubectl apply -f - <<'EOF'\n{\"kind\":\"Pod\"}\nEOF\nkubectl get pods"),["kubectl apply -f - <<'EOF'\n{\"kind\":\"Pod\"}\nEOF",'kubectl get pods']);
 assert.equal(splitCommands('echo $(\n kubectl get pods\n)').length,1);
 assert.throws(()=>splitCommands('kubectl get pods\necho "unfinished'));
 assert.throws(()=>splitCommands('echo '+ 'x'.repeat(2001)));
});
test('shell control blocks, dependent assignments and pipe continuations stay complete',()=>{
 for(const source of ['for f in a b; do\n echo "$f"\ndone','while true; do\n echo ok\ndone','if true; then\n echo yes\nelse\n echo no\nfi','{\n echo one\n echo two\n}','W=$(mktemp -d)\necho "$W"'])assert.equal(splitCommands(source).length,1);
 assert.deepEqual(splitCommands('kubectl get pods |\n grep web'),['kubectl get pods | grep web']);
 for(const source of ['for f in a; do\n echo "$f"','while true; do','if true; then','{\necho one','echo "unfinished','kubectl get pods |'])assert.throws(()=>splitCommands(source));
});
