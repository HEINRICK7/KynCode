import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../dist/index.js',import.meta.url));
const root=mkdtempSync(join(tmpdir(),'kyn-learning-cli-'));
const project=join(root,'project'),worker=join(root,'worker');
function run(command,args,options={},expected=0){
  const r=spawnSync(command,args,{encoding:'utf8',timeout:30000,...options});
  assert.equal(r.status,expected,r.stderr||r.error?.message);return r;
}
function git(...args){return run('git',['-C',project,...args]).stdout.trim();}
function kyn(dir,args,input,expected=0){return run(process.execPath,[cli,...args,'--project',dir],input===undefined?{}:{input:JSON.stringify(input)},expected);}
function json(dir,args,input,expected=0){return JSON.parse(kyn(dir,args,input,expected).stdout);}
function gate(spec,expected){const plan=json(project,['quality','plan',spec]);return json(project,['quality','run',spec,'--approve',plan.approvalDigest],undefined,expected);}
const local={id:'review',kind:'skill',description:'Review rules',enabled:true,capabilities:['review'],source:{kind:'local',path:'skills/review/SKILL.md'}};
const remote={id:'mcp-demo',kind:'mcp',description:'Example reference, not a connection',enabled:true,capabilities:['read'],source:{kind:'remote',url:'https://example.invalid/mcp',revision:'v1'}};
function manifest(entries){writeFileSync(join(project,'.kyncode/registry.json'),JSON.stringify({schemaVersion:1,entries}));}
function checkpoint(){return json(project,['checkpoint','--input','-'],{workflow:'pix',agent:'codex',session:'session-a',objective:'Fix Pix',status:'ready',decisions:[],completed:[],filesChanged:[],checks:[],blockers:[],nextAction:'Review failing payment test'});}
try{
  mkdirSync(project);git('init','-b','main');kyn(project,['setup']);
  mkdirSync(join(project,'skills/review'),{recursive:true});
  writeFileSync(join(project,'skills/review/SKILL.md'),'# Review\nReview business rules.\n');
  manifest([local,remote]);
  writeFileSync(join(project,'state.txt'),'bad');
  writeFileSync(join(project,'gate.mjs'),'import {readFileSync} from "node:fs"; console.log("PRIVATE_CANARY");process.exit(readFileSync("state.txt","utf8")==="good"?0:7);');
  writeFileSync(join(project,'.kyncode/quality.json'),JSON.stringify({schemaVersion:1,gates:[{id:'tests',kind:'command',program:'node',args:['gate.mjs'],timeoutMs:3000}]}));
  git('add','.');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','initial');
  git('worktree','add','-b','worker',worker);
  const empty=json(project,['insights','report']);
  assert.equal(empty.usage.reportedCostMicrosUsd,null);
  assert.equal(empty.quality.runs,0);
  const spec=json(project,['spec','create','--input','-'],{workflow:'pix',title:'Pix',objective:'Fix Pix payment',criteria:[{id:'test',description:'Gate check',gates:['tests']}]});
  const h=json(project,['harness','start','--spec',spec.id,'--agent','codex','--session','session-a','--max-attempts','3']);
  const draft={harnessId:h.runId,attempt:1,source:'provider_report',reference:'receipt-1',model:'example-model',inputTokens:100,outputTokens:20,costMicrosUsd:150};
  assert.match(kyn(project,['usage','record','--input','-'],draft,1).stderr,/closed/i);
  const f1=gate(spec.id,1);
  json(project,['harness','fail',h.runId,'--reason','PRIVATE_REASON']);
  assert.match(kyn(worker,['usage','record','--input','-'],draft,1).stderr,/owned/i);
  json(project,['usage','record','--input','-'],draft);
  assert.match(kyn(project,['usage','record','--input','-'],draft,1).stderr,/already recorded/i);
  const cp=checkpoint();
  json(project,['harness','resume',h.runId,'--session','session-b','--checkpoint',cp.id,'--confirm-stopped']);
  const f2=gate(spec.id,1);
  const report=json(worker,['insights','report','--workflow','pix','--token-budget','1000','--cost-budget-micros-usd','100']);
  assert.equal(report.quality.failed,2);
  assert.equal(report.harness.attempts,2);
  assert.equal(report.harness.retries,1);
  assert.equal(report.usage.reportedInputTokens,100);
  assert.equal(report.usage.budgets.tokens.status,'unknown_incomplete');
  assert.equal(report.usage.budgets.costMicrosUsd.status,'reported_exceeded');
  assert.ok(!JSON.stringify(report).includes('PRIVATE_'));
  const reviewer=generateKeyPairSync('ed25519');
  const attacker=generateKeyPairSync('ed25519');
  const pubFile=join(root,'learning-reviewer.pub.pem');
  const privFile=join(root,'learning-reviewer.priv.pem');
  const sigFile=join(root,'learning-review.sig');
  writeFileSync(pubFile,reviewer.publicKey.export({format:'pem',type:'spki'}));
  writeFileSync(privFile,reviewer.privateKey.export({format:'pem',type:'pkcs8'}));
  assert.match(kyn(project,['learning','reviewer','add','--reviewer','human:reviewer-a','--public-key',privFile],undefined,1).stderr,/public PEM/i);
  assert.match(kyn(project,['learning','reviewer','add','--reviewer','agent:codex','--public-key',pubFile],undefined,1).stderr,/agent|self-approval/i);
  json(project,['learning','reviewer','add','--reviewer','human:reviewer-a','--public-key',pubFile]);
  assert.equal(json(project,['learning','reviewer','list']).length,1);
  const proposals=json(project,['learning','proposals','--workflow','pix']);
  assert.equal(proposals.length,1);
  assert.deepEqual(proposals[0].evidenceIds,[f1.id,f2.id].sort());
  const governance=readFileSync(join(project,'.kyncode/governance.md'),'utf8');
  assert.match(kyn(project,['learning','review-challenge',proposals[0].id,'--workflow','pix','--decision','accept','--reviewer','human:ghost','--note','Investigate failing regression'],undefined,1).stderr,/not registered/i);
  const ch=json(project,['learning','review-challenge',proposals[0].id,'--workflow','pix','--decision','accept','--reviewer','human:reviewer-a','--note','Investigate failing regression','--json']);
  writeFileSync(sigFile,sign(null,Buffer.from(ch.challenge,'utf8'),attacker.privateKey));
  assert.match(kyn(project,['learning','review',proposals[0].id,'--workflow','pix','--decision','accept','--reviewer','human:reviewer-a','--note',ch.note,'--recorded-at',ch.recordedAt,'--signature',sigFile],undefined,1).stderr,/invalid Ed25519 signature/i);
  writeFileSync(sigFile,sign(null,Buffer.from(ch.challenge,'utf8'),reviewer.privateKey));
  assert.match(kyn(project,['learning','review',proposals[0].id,'--workflow','pix','--decision','accept','--reviewer','human:reviewer-a','--note','Tampered rationale','--recorded-at',ch.recordedAt,'--signature',sigFile],undefined,1).stderr,/invalid Ed25519 signature/i);
  const reviewed=json(project,['learning','review',proposals[0].id,'--workflow','pix','--decision','accept','--reviewer','human:reviewer-a','--note',ch.note,'--recorded-at',ch.recordedAt,'--signature',sigFile]);
  assert.equal(reviewed.policyChanged,false);
  assert.equal(reviewed.schemaVersion,2);
  assert.equal(readFileSync(join(project,'.kyncode/governance.md'),'utf8'),governance);
  assert.equal(json(worker,['learning','proposals'])[0].disposition,'accept');
  // Tampering review note on disk fails closed.
  const commonDir=resolve(project,git('rev-parse','--git-common-dir'));
  const reviewFile=join(commonDir,'kyncode','learning','v1','reviews',`${reviewed.id}.json`);
  const reviewOrig=readFileSync(reviewFile,'utf8');
  writeFileSync(reviewFile,JSON.stringify({...JSON.parse(reviewOrig),note:'tampered'})+'\n',{mode:0o600});
  assert.match(kyn(project,['learning','reviews'],undefined,1).stderr,/tampered|challenge|signature/i);
  writeFileSync(reviewFile,reviewOrig,{mode:0o600});
  gate(spec.id,1);
  const updated=json(project,['learning','proposals'])[0];
  assert.notEqual(updated.id,proposals[0].id);
  assert.equal(updated.disposition,'pending');
  assert.match(kyn(project,['learning','review-challenge',proposals[0].id,'--decision','accept','--reviewer','human:reviewer-a','--note','old'],undefined,1).stderr,/not current/i);
  json(project,['harness','fail',h.runId,'--reason','Second interruption']);
  const second={...draft,attempt:2,source:'operator_report',reference:'receipt-2',inputTokens:0,outputTokens:0,costMicrosUsd:null};
  json(project,['usage','record','--input','-'],second);
  const suggestions=json(project,['learning','proposals']);
  assert.ok(suggestions.some(p=>p.kind==='reported_agent_failure'));
  json(project,['harness','resume',h.runId,'--session','session-c','--checkpoint',cp.id,'--confirm-stopped']);
  writeFileSync(join(project,'state.txt'),'good');
  const good=gate(spec.id,0);
  json(project,['spec','finish',spec.id,'--run',good.id]);
  json(project,['harness','finish',h.runId,'--run',good.id]);
  const end=json(project,['insights','report']);
  assert.equal(end.quality.passed,1);assert.equal(end.quality.failed,3);
  assert.equal(end.harness.statuses.completed,1);assert.equal(end.usage.attempts,3);assert.equal(end.usage.tokenAttempts,2);assert.equal(end.usage.costAttempts,1);
  assert.equal(json(project,['usage','list']).length,2);
  // Local reviewed content is scoped by SHA-256, remote metadata is never fetched.
  const registry=json(project,['registry','list']);
  assert.equal(registry.length,2);
  assert.equal(registry.find(e=>e.id===remote.id).provenance,'remote-reference-unverified');
  const original=registry.find(e=>e.id===local.id);
  assert.equal(original.status,'pending');
  assert.match(kyn(project,['registry','approve',local.id,'--digest','0'.repeat(64),'--note','wrong'],undefined,1).stderr,/digest/i);
  json(project,['registry','approve',local.id,'--digest',original.reviewDigest,'--note','Reviewed metadata']);
  assert.equal(json(worker,['registry','show',local.id]).status,'approved');
  writeFileSync(join(worker,'skills/review/SKILL.md'),'# Changed\nDifferent content.\n');
  const changed=json(worker,['registry','show',local.id]);
  assert.notEqual(changed.reviewDigest,original.reviewDigest);
  assert.equal(changed.status,'pending');
  json(worker,['registry','revoke',local.id,'--digest',original.reviewDigest,'--note','Retire old approval']);
  assert.equal(json(project,['registry','show',local.id]).status,'revoked');
  assert.match(kyn(project,['registry','approve',local.id,'--digest',original.reviewDigest,'--note','again'],undefined,1).stderr,/pending/i);
  assert.equal(json(project,['registry','history']).length,2);
  manifest([{...local,enabled:false,source:{kind:'local',path:'skills/missing/SKILL.md'}}]);
  assert.equal(json(project,['registry','show',local.id]).status,'disabled');
  mkdirSync(join(project,'skills/link'));
  const outside=join(root,'outside.md');writeFileSync(outside,'Outside');
  symlinkSync(outside,join(project,'skills/link/SKILL.md'));
  manifest([{...local,source:{kind:'local',path:'skills/link/SKILL.md'}}]);
  assert.match(kyn(project,['registry','list'],undefined,1).stderr,/symlink/i);
  writeFileSync(join(project,'skills/review/SKILL.md'),'api_key=abcdefghijklmnop');
  manifest([local]);
  const rejected=kyn(project,['registry','list'],undefined,1);
  assert.match(rejected.stderr,/credential/i);assert.ok(!rejected.stderr.includes('abcdefghijklmnop'));
  console.log('PASS: local metrics, reported budget coverage, recurring evidence, durable reviews, stale proposals, scoped immutable usage, cross-worktree registry, content-bound approval/revocation and denied paths.');
}finally{rmSync(root,{recursive:true,force:true});}
