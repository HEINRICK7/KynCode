import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli=fileURLToPath(new URL('../dist/index.js',import.meta.url));
const root=mkdtempSync(join(tmpdir(),'kyn-harness-cli-'));
const project=join(root,'project'), worker=join(root,'worker'), bin=join(root,'bin');
function run(command,args,options={},expected=0){
  const r=spawnSync(command,args,{encoding:'utf8',timeout:30000,...options});
  assert.equal(r.status,expected,r.stderr||r.error?.message);
  return r;
}
function git(...args){return run('git',['-C',project,...args]).stdout.trim();}
function kyn(dir,args,input,expected=0,env=process.env){
  return run(process.execPath,[cli,...args,'--project',dir],{env,...(input===undefined?{}:{input:JSON.stringify(input)})},expected);
}
function json(dir,args,input,expected=0,env=process.env){return JSON.parse(kyn(dir,args,input,expected,env).stdout);}
function checkpoint(dir,workflow,session,parentId){
  return json(dir,['checkpoint','--input','-'],{workflow,agent:'codex',session,objective:'Deduplicate Pix',status:'ready',decisions:[],completed:[],filesChanged:[],checks:[],blockers:[],nextAction:'Resume payment validation',...(parentId?{parentId}:{})});
}
function concurrentPause(id,cp){
  return new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,[cli,'harness','pause',id,'--checkpoint',cp,'--reason','concurrent pause','--project',project],{stdio:['ignore','pipe','pipe']});
    p.stdout.resume();p.stderr.resume();p.on('error',reject);p.on('exit',resolve);
  });
}
try {
  mkdirSync(project); mkdirSync(bin);
  git('init','-b','main');
  kyn(project,['setup']);
  writeFileSync(join(project,'README.md'),'# Pix\nDeduplicate payment events.\n');
  writeFileSync(join(project,'state.txt'),'bad');
  writeFileSync(join(project,'gate.mjs'),'import {readFileSync} from "node:fs"; process.exit(readFileSync("state.txt","utf8")==="good"?0:7);');
  writeFileSync(join(project,'.kyncode/quality.json'),JSON.stringify({schemaVersion:1,gates:[{id:'tests',kind:'command',program:'node',args:['gate.mjs'],timeoutMs:3000}]}));
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','initial');
  git('worktree','add','-b','worker',worker);
  const spec=json(project,['spec','create','--input','-'],{workflow:'pix',title:'Deduplicate Pix',objective:'Fix Pix payment deduplication',criteria:[{id:'test',description:'Test passes',gates:['tests']}]});
  const session='orca_session_id:session-alpha';
  const started=json(project,['harness','start','--spec',spec.id,'--agent','codex','--session',session,'--max-attempts','2']);
  const id=started.runId;
  assert.equal(started.effectiveStatus,'running');
  assert.equal(started.attempt,1);
  assert.equal(json(worker,['harness','status',id]).worktreeId,started.worktreeId);
  assert.match(kyn(worker,['harness','cancel',id,'--reason','foreign'],undefined,1).stderr,/another worktree/i);
  const prepared=json(project,['harness','context',id,'--json']);
  assert.ok(prepared.prompt.includes(id));
  assert.ok(prepared.prompt.includes(spec.id));
  assert.ok(prepared.prompt.includes('Deduplicate payment events'));
  // A deterministic fake CLI tests actual shell-free adapter invocation and response sanitization;
  // it is deliberately not an Orca installation.
  if(process.platform==='linux'){
    const trace=join(root,'orca-invocations.jsonl');
    writeFileSync(join(bin,'orca-ide'),`#!/usr/bin/env node
const fs=require('node:fs');const a=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify(a)+'\\n');
if(a[0]==='status')console.log(JSON.stringify({ok:true,result:{connected:true}}));
else if(a[0]==='worktree'&&a[1]==='show')console.log(JSON.stringify({ok:true,result:{id:'example'}}));
else if(a[0]==='agent'&&a[1]==='show'&&a[2]===${JSON.stringify(session)})console.log(JSON.stringify({ok:true,result:{agent:{state:'working',workingMode:'monitoring',mainAgentState:'done',transcript:'PRIVATE_CANARY'}}}));
else process.exit(2);
`,{mode:0o700});
    const env={...process.env,PATH:bin+delimiter+process.env.PATH};
    const probe=json(project,['harness','orca-probe'],undefined,0,env);
    assert.equal(probe.runtime,'responded');
    assert.equal(probe.worktree,'responded');
    assert.equal(probe.identityVerified,false);
    const observed=json(project,['harness','observe',id],undefined,0,env);
    assert.equal(observed.effectiveStatus,'running');
    assert.equal(observed.lastObservation.mainAgentState,'done');
    assert.equal(observed.lastObservation.state,'working');
    assert.ok(!JSON.stringify(observed).includes('PRIVATE_CANARY'));
    const calls=readFileSync(trace,'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(calls,[['status','--json'],['worktree','show','--worktree','path:'+project,'--json'],['agent','show',session,'--json']]);
  }
  const failedPlan=json(project,['quality','plan',spec.id]);
  const failed=json(project,['quality','run',spec.id,'--approve',failedPlan.approvalDigest],undefined,1);
  assert.match(kyn(project,['harness','finish',id,'--run',failed.id],undefined,1).stderr,/completion requires/i);
  const cp=checkpoint(project,'pix','session-alpha');
  const race=await Promise.all([concurrentPause(id,cp.id),concurrentPause(id,cp.id)]);
  assert.deepEqual(race.sort(),[0,1]);
  const paused=json(project,['harness','status',id]);
  assert.equal(paused.status,'paused');
  assert.equal(paused.events.filter(e=>e.type==='paused').length,1);
  assert.match(kyn(project,['harness','resume',id,'--session','session-beta','--checkpoint',cp.id],undefined,1).stderr,/confirm/i);
  const other=checkpoint(project,'other','other');
  assert.match(kyn(project,['harness','resume',id,'--session','session-beta','--checkpoint',other.id,'--confirm-stopped'],undefined,1).stderr,/different workflow/i);
  const resumed=json(project,['harness','resume',id,'--session','session-beta','--checkpoint',cp.id,'--confirm-stopped']);
  assert.equal(resumed.attempt,2);
  assert.equal(resumed.lastObservation,null);
  assert.ok(json(project,['harness','context',id,'--json']).prompt.includes('Resume payment validation'));
  writeFileSync(join(project,'state.txt'),'good');
  const goodPlan=json(project,['quality','plan',spec.id]);
  const good=json(project,['quality','run',spec.id,'--approve',goodPlan.approvalDigest]);
  assert.match(kyn(project,['harness','finish',id,'--run',good.id],undefined,1).stderr,/completed specification/i);
  const completion=json(project,['spec','finish',spec.id,'--run',good.id]);
  const done=json(project,['harness','finish',id,'--run',good.id]);
  assert.equal(done.status,'completed');
  assert.equal(done.completion.completionId,completion.id);
  assert.equal(json(project,['harness','status',id]).evidenceState,'current');
  assert.equal(json(worker,['harness','status',id]).evidenceState,'other_worktree');
  assert.match(kyn(project,['harness','cancel',id,'--reason','late'],undefined,1).stderr,/terminal/i);
  // A past receipt from the previous run cannot be reused to complete a fresh attempt.
  const next=json(project,['harness','start','--spec',spec.id,'--agent','codex','--session','new','--max-attempts','1']);
  assert.match(kyn(project,['harness','finish',next.runId,'--run',good.id],undefined,1).stderr,/during this attempt/i);
  const last=checkpoint(project,'pix','new',cp.id);
  json(project,['harness','fail',next.runId,'--reason','agent stopped','--checkpoint',last.id]);
  assert.match(kyn(project,['harness','resume',next.runId,'--session','retry','--checkpoint',last.id,'--confirm-stopped'],undefined,1).stderr,/attempt limit/i);
  json(project,['harness','cancel',next.runId,'--reason','attempts exhausted']);
  const newWorker=json(worker,['harness','start','--spec',spec.id,'--agent','opencode','--session','worker','--checkpoint',cp.id]);
  assert.equal(newWorker.checkpointId,cp.id);
  assert.notEqual(newWorker.worktreeId,started.worktreeId);
  writeFileSync(join(project,'state.txt'),'modified');
  assert.equal(json(project,['harness','status',id]).evidenceState,'stale');
  assert.equal(json(project,['harness','list']).length,3);
  console.log('PASS: actual quality fail/pass, explicit recovery, concurrent pause, attempt limit, stale receipt rejection, cross-worktree protection, context, Orca CLI fixture.');
} finally {rmSync(root,{recursive:true,force:true});}
