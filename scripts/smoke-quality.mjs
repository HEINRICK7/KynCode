import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'kyn-quality-cli-'));
const project = join(root, 'project');
const worker = join(root, 'worker');
function run(command, args, options = {}, expected = 0) {
  const result=spawnSync(command,args,{encoding:'utf8',timeout:30000,...options});
  assert.equal(result.status,expected,result.stderr||result.error?.message);
  return result;
}
function git(...args){return run('git',['-C',project,...args]).stdout.trim();}
function kyn(dir,args,input,expected=0){
  return run(process.execPath,[cli,...args,'--project',dir],input===undefined?{}:{input:JSON.stringify(input)},expected);
}
function json(dir,args,input,expected=0){return JSON.parse(kyn(dir,args,input,expected).stdout);}
function plan(id){return json(project,['quality','plan',id]);}
function gateRun(id,expected){return json(project,['quality','run',id,'--approve',plan(id).approvalDigest],undefined,expected);}
try{
  mkdirSync(project);
  git('init','-b','main');
  kyn(project,['setup']);
  mkdirSync(join(project,'src/domain'),{recursive:true});
  mkdirSync(join(project,'src/application'));
  writeFileSync(join(project,'src/domain/model.ts'),'export const status = "bad";\n');
  writeFileSync(join(project,'src/application/use.ts'),'import {status} from "../domain/model.js"; export const result=status;\n');
  writeFileSync(join(project,'gate.mjs'),'import {readFileSync} from "node:fs"; process.exit(readFileSync("src/domain/model.ts","utf8").includes("good")?0:7);\n');
  writeFileSync(join(project,'.kyncode/quality.json'),JSON.stringify({schemaVersion:1,gates:[
    {id:'tests',kind:'command',program:'node',args:['gate.mjs'],timeoutMs:3000},
    {id:'architecture',kind:'architecture',sourceRoot:'src'}
  ]}));
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','initial');
  git('worktree','add','-b','worker',worker);
  const spec=json(project,['spec','create','--input','-'],{workflow:'pix',title:'Validate status',objective:'Implement good state',criteria:[{id:'status',description:'Test exits successfully',gates:['tests']},{id:'layers',description:'Domain does not import application',gates:['architecture']}]});
  const id=spec.id;
  assert.equal(json(project,['spec','status',id]).state,'planned');
  const stalePlan=plan(id);
  const failed=gateRun(id,1);
  assert.equal(failed.results[0].exitCode,7);
  assert.equal(json(project,['spec','status',id]).state,'blocked');
  assert.match(kyn(project,['spec','finish',id,'--run',failed.id],undefined,1).stderr,/pass/i);
  writeFileSync(join(project,'src/domain/model.ts'),'import "../application/use.js"; export const status = "good";\n');
  assert.match(kyn(project,['quality','run',id,'--approve',stalePlan.approvalDigest],undefined,1).stderr,/approval/i);
  const archFail=gateRun(id,1);
  assert.equal(archFail.results[0].status,'passed');
  assert.equal(archFail.results[1].status,'failed');
  assert.match(archFail.results[1].diagnostics.join(' '),/boundary/);
  writeFileSync(join(project,'src/domain/model.ts'),'export const status = "good";\n');
  const good=gateRun(id,0);
  assert.equal(good.passed,true);
  assert.equal(json(project,['spec','status',id]).state,'ready');
  const done=json(project,['spec','finish',id,'--run',good.id]);
  assert.equal(json(project,['spec','status',id]).state,'done');
  assert.equal(json(project,['spec','finish',id,'--run',good.id]).id,done.id);
  assert.match(kyn(worker,['spec','finish',id,'--run',good.id],undefined,1).stderr,/worktree/i);
  json(project,['handoff','--input','-'],{workflow:'pix',agent:'codex',session:'quality-session',objective:'Good state',status:'ready',decisions:[],completed:['Quality execution'],filesChanged:['src/domain/model.ts'],checks:[],blockers:[],nextAction:'Review receipt'});
  const packet=json(project,['resume','pix','--spec',id]);
  assert.equal(packet.quality.runId,good.id);
  assert.equal(packet.quality.state,'done');
  assert.ok(packet.budget.usedChars<=packet.budget.maxChars);
  writeFileSync(join(project,'extra.ts'),'export {};');
  assert.equal(json(project,['spec','status',id]).state,'stale');
  assert.match(kyn(project,['spec','finish',id,'--run',good.id],undefined,1).stderr,/stale/i);
  // A second spec config with a gate that mutates source cannot be approved.
  writeFileSync(join(project,'.kyncode/quality.json'),JSON.stringify({schemaVersion:1,gates:[{id:'tests',kind:'command',program:'node',args:['-e','require("node:fs").writeFileSync("extra.ts","changed");'],timeoutMs:3000},{id:'architecture',kind:'architecture',sourceRoot:'src'}]}));
  const mutating=gateRun(id,1);
  assert.equal(mutating.invalidReason,'workspace_changed');
  assert.equal(mutating.results.length,1);
  assert.equal(json(project,['quality','history',id]).length,4);
  console.log('PASS: actual failing test, architecture violation, corrected re-run, completion, stale snapshot, mutation, cross-worktree refusal and memory resume evidence.');
}finally{rmSync(root,{recursive:true,force:true});}
