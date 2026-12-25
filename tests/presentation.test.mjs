import test from 'node:test';
import assert from 'node:assert/strict';
import {isTableOutput} from '../web/ui/lesson.js';
test('terminal prose wraps while aligned rows retain columns',()=>{
 for(const value of ['{"message": "a very long condition"}', 'Events: Warning  FailedScheduling  nodes did not match\nnode: Taints <none>', 'plain text\nnext line'])assert.equal(isTableOutput(value),false);
 for(const value of ['NAME    READY   STATUS\nweb-a   1/1     Running', 'web-a   1/1   Running\nweb-b   1/1   Running', 'PID PPID CMD\n1   0    sleep 300'])assert.equal(isTableOutput(value),true);
});
