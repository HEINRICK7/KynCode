import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../dist/index.js',import.meta.url));
const root=mkdtempSync(join(tmpdir(),'kyn-runtime-'));
const project=join(root,"project with space"),worker=join(root,'worker');
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const keyFile=join(root,'reviewer.pem'),sigFile=join(root,'signature.bin');
writeFileSync(keyFile,publicKey.export({format:'pem',type:'spki'}));
function run(cmd,args,input,expected=0){
  const q=spawnSync(cmd,args,{encoding:'utf8',timeout:30000,...(input===undefined?{}:{input:JSON.stringify(input)})});
  assert.equal(q.status,expected,q.stderr||q.stdout||q.error?.message);
  return q;
}
const git=(dir,...args)=>run('git',['-C',dir,...args]);
const kyn=(dir,args,input,code=0)=>run(process.execPath,[cli,...args,'--project',dir],input,code);
const json=(dir,args,input,code=0)=>JSON.parse(kyn(dir,args,input,code).stdout);
const policy={reads:['src/**'],writes:['src/**'],deny:['src/private/**'],commands:[{program:'node',args:['gate.mjs']}],tools:[],tokenLimit:null,costLimitMicros:null,designReview:false};
const command={kind:'command',target:'node',args:['gate.mjs']};
function event(dir,tool,input,call='call-1',extra={}){
  return {session_id:'native-session-1',cwd:dir,hook_event_name:'PreToolUse',tool_name:tool,tool_use_id:call,tool_input:input,...extra};
}
try{
  mkdirSync(project);git(project,'init','-b','main');kyn(project,['setup']);
  mkdirSync(join(project,'src'));writeFileSync(join(project,'src/a.txt'),'initial');
  writeFileSync(join(project,'gate.mjs'),'process.exit(0);');
  writeFileSync(join(project,'.kyncode/quality.json'),JSON.stringify({schemaVersion:1,gates:[{id:'test',kind:'command',program:'node',args:['gate.mjs'],timeoutMs:3000}]}));
  writeFileSync(join(project,'.kyncode/runtime.json'),JSON.stringify({schemaVersion:1,requireRuntime:true}));
  git(project,'add','.');git(project,'-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','baseline');
  git(project,'worktree','add','-b','worker',worker);
  const spec=json(project,['spec','create','--input','-'],{workflow:'runtime',title:'Runtime verification',objective:'Verify provider preflight',criteria:[{id:'ok',description:'Gate passes',gates:['test']}]});
  const start=(dir)=>json(dir,['harness','start','--spec',spec.id,'--agent','orca','--session','orca_session_id:example','--contract-policy','-'],policy);
  const run1=start(project),contract=run1.contract.id;
  const b=json(project,['runtime','bind',contract,'--provider','claude','--session','native-session-1','--public-key',keyFile]);
  assert(!JSON.stringify(b).includes('native-session-1'));
  const cfg=json(project,['runtime','config',b.id]);assert(cfg.hooks.PreToolUse&&cfg.hooks.PostToolUse&&cfg.hooks.SessionStart);
  const hook=(e,code=0)=>run('/bin/sh',['-c',cfg.hooks[e.hook_event_name][0].hooks[0].command],e,code);
  hook({session_id:'native-session-1',cwd:project,hook_event_name:'SessionStart'});
  hook(event(project,'Read',{file_path:join(project,'src/a.txt')},'read-1'));
  hook(event(project,'Read',{file_path:'/etc/passwd'},'read-2'),2);
  hook(event(project,'Glob',{pattern:'**'},'glob-1'),2);
  hook(event(project,'Bash',{command:'node gate.mjs; echo no'},'shell-1'),2);
  hook(event(project,'Read',{file_path:join(project,'src/a.txt')},'read-3',{session_id:'wrong-session'}),2);
  kyn(worker,['runtime','hook',b.id],event(worker,'Read',{file_path:join(worker,'src/a.txt')}),2);
  const secret='PRIVATE_CANARY_DO_NOT_PERSIST';
  hook(event(project,'Write',{file_path:join(project,'src/a.txt'),content:secret},'write-1'));
  // The native hook does not perform the write.
  assert.equal((await import('node:fs')).readFileSync(join(project,'src/a.txt'),'utf8'),'initial');
  const legacy=json(project,['contract','check',contract,'--input','-'],command,2);
  json(project,['contract','approve-action',contract,'--input','-','--digest',legacy.approvalDigest,'--note','Legacy unsigned review'],command);
  const pending=hook(event(project,'Bash',{command:'node gate.mjs'},'cmd-1'),2);
  const request=/runtime review ([a-f0-9-]{36})/.exec(pending.stderr)?.[1];assert(request);
  kyn(project,['runtime','challenge',request,'--input','-'],{...command,args:['wrong.mjs']},1);
  const challenge=kyn(project,['runtime','challenge',request,'--input','-'],command).stdout;
  assert.match(challenge,/^[a-f0-9]{64}$/);
  const wrong=generateKeyPairSync('ed25519').privateKey;
  writeFileSync(sigFile,sign(null,Buffer.from(challenge),wrong));
  kyn(project,['runtime','approve',request,'--signature',sigFile],undefined,1);
  writeFileSync(sigFile,sign(null,Buffer.from(challenge),privateKey));
  json(project,['runtime','approve',request,'--signature',sigFile]);
  hook(event(project,'Bash',{command:'node gate.mjs'},'cmd-2'));
  // New bytes invalidate the signed review; same command receives a new request.
  writeFileSync(join(project,'src/a.txt'),'changed');
  const fresh=hook(event(project,'Bash',{command:'node gate.mjs'},'cmd-3'),2);
  assert.notEqual(/runtime review ([a-f0-9-]{36})/.exec(fresh.stderr)?.[1],request);
  kyn(project,['runtime','challenge',request,'--input','-'],command,1);
  hook({session_id:'native-session-1',cwd:project,hook_event_name:'Stop'});
  assert.equal(json(project,['harness','status',run1.runId]).status,'running');
  const plan=json(project,['quality','plan',spec.id]),quality=json(project,['quality','run',spec.id,'--approve',plan.approvalDigest]);
  json(project,['spec','finish',spec.id,'--run',quality.id]);
  const audit=json(project,['contract','audit',contract],undefined,1);
  json(project,['contract','review',contract,'--kind','delivery','--digest',audit.reviewDigest,'--note','Reviewed fixture']);
  assert.match(kyn(project,['harness','finish',run1.runId,'--run',quality.id],undefined,1).stderr,/matched successful hook evidence/i);
  hook(event(project,'Write',{file_path:join(project,'src/a.txt'),content:secret},'write-1',{hook_event_name:'PostToolUse',tool_response:{content:secret}}));
  const history=json(project,['runtime','history',b.id]);
  assert(!JSON.stringify(history).includes(secret)&&!JSON.stringify(history).includes('native-session-1'));
  assert.equal(history.events.filter(e=>e.outcome==='review').length,2);
  assert.match(kyn(project,['contract','finish',contract,'--run',quality.id],undefined,1).stderr,/signed current delivery approval/i);
  const delivery=json(project,['runtime','delivery-request',b.id,'--digest',audit.reviewDigest]);
  assert.equal(delivery.purpose,'delivery');
  writeFileSync(sigFile,sign(null,Buffer.from(delivery.challenge),privateKey));
  json(project,['runtime','approve',delivery.id,'--signature',sigFile]);
  hook(event(project,'Read',{file_path:join(project,'src/a.txt')},'later-read'));
  hook(event(project,'Read',{file_path:join(project,'src/a.txt')},'later-read',{hook_event_name:'PostToolUse'}));
  assert.match(kyn(project,['contract','finish',contract,'--run',quality.id],undefined,1).stderr,/signed current delivery approval/i);
  const refreshed=json(project,['runtime','delivery-request',b.id,'--digest',audit.reviewDigest]);
  assert.notEqual(refreshed.id,delivery.id);
  writeFileSync(sigFile,sign(null,Buffer.from(refreshed.challenge),privateKey));
  json(project,['runtime','approve',refreshed.id,'--signature',sigFile]);
  const done=json(project,['contract','finish',contract,'--run',quality.id]);assert.equal(done.status,'completed');
  // Separate Codex contract/worktree checks apply_patch paths and denies remote calls.
  const run2=start(worker);
  const wp=json(worker,['quality','plan',spec.id]),wq=json(worker,['quality','run',spec.id,'--approve',wp.approvalDigest]);
  json(worker,['spec','finish',spec.id,'--run',wq.id]);
  const wa=json(worker,['contract','audit',run2.contract.id],undefined,1);
  json(worker,['contract','review',run2.contract.id,'--kind','delivery','--digest',wa.reviewDigest,'--note','Strict runtime fixture']);
  assert.match(kyn(worker,['contract','finish',run2.contract.id,'--run',wq.id],undefined,1).stderr,/requires a native runtime binding/i);

  const c=json(worker,['runtime','bind',run2.contract.id,'--provider','codex','--session','native-session-1','--public-key',keyFile]);
  const patch='*** Begin Patch\n*** Update File: src/a.txt\n@@\n-initial\n+change\n*** End Patch';
  kyn(worker,['runtime','hook',c.id],event(worker,'apply_patch',{command:patch},'patch-1',{tool_cwd:worker}));
  kyn(worker,['runtime','hook',c.id],event(worker,'apply_patch',{command:patch.replace('src/a.txt','outside.txt')},'patch-2',{tool_cwd:worker}),2);
  kyn(worker,['runtime','hook',c.id],event(worker,'Bash',{command:'node gate.mjs'},'remote',{tool_cwd:worker,tool_target_is_remote:true}),2);
  // Post without allowed preflight must be recorded as unmatched.
  assert.match(kyn(worker,['runtime','hook',c.id],event(worker,'apply_patch',{command:patch.replace('src/a.txt','src/b.txt')},'patch-1',{hook_event_name:'PostToolUse',tool_cwd:worker})).stderr,/no_matching_preflight/);
  const report=json(worker,['runtime','report']);
  assert.match(kyn(worker,['control','dashboard']).stdout,/Native runtime/);
  assert.equal(json(worker,['control','report']).runtime.bindings.length,2);
  assert.equal(report.bindings.length,2);
  assert.equal(report.bindings.find(x=>x.id===c.id).unmatched,1);
  console.log('PASS: native-hook fixtures, signed Ed25519 reviews, legacy approval cannot bypass runtime, invalid signature, snapshot drift, cross-worktree/session refusal, safe patch, privacy, lifecycle and guarded completion.');
}finally{rmSync(root,{recursive:true,force:true});}
