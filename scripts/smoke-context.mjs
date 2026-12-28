import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'kyn-context-cli-'));
const project = join(root, 'project');
const worker = join(root, 'worker');
const globalPolicy = join(root, 'global.md');
function run(command, args, options = {}, expected = 0) {
  const result = spawnSync(command, args, {encoding:'utf8',timeout:30000,...options});
  assert.equal(result.status,expected,result.stderr||result.error?.message);
  return result;
}
function git(...args) {return run('git',['-C',project,...args]).stdout.trim();}
function kyn(dir,args,input,expected=0) {
  return run(process.execPath,[cli,...args,'--project',dir],input===undefined?{}:{input:JSON.stringify(input)},expected);
}
function json(dir,args,input) {return JSON.parse(kyn(dir,args,input).stdout);}
function manifest(documents) {
  writeFileSync(join(project,'.kyncode/context.json'),JSON.stringify({schemaVersion:1,documents}));
}
function packet(dir,extra=[]) {return json(dir,['prepare','--task','deduplicacao Pix','--agent','orca','--json',...extra]);}
try {
  mkdirSync(project);
  git('init','-b','main');
  kyn(project,['setup']);
  mkdirSync(join(project,'docs'));
  writeFileSync(join(project,'docs/pix.md'),'# Pagamentos\nPix deduplicação: estado confirmado.\n');
  writeFileSync(join(project,'docs/ui.md'),'# Menu\nReact e layout.\n');
  writeFileSync(join(project,'docs/extra.md'),'Pix unapproved document.\n');
  writeFileSync(join(project,'.gitignore'),'docs/ignored.md\n');
  writeFileSync(join(project,'docs/ignored.md'),'Pix ignored.\n');
  writeFileSync(globalPolicy,'# Global\nRequire human review for policy conflict.\n');
  manifest(['docs/pix.md','docs/ui.md']);
  writeFileSync(join(project,'.kyncode/quality.json'),JSON.stringify({schemaVersion:1,gates:[{id:'tests',kind:'command',program:'node',args:['-e','process.exit(0)'],timeoutMs:3000}]}));
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','initial');
  git('worktree','add','-b','worker',worker);
  const idx=json(project,['index']);
  assert.equal(idx.documents.length,2);
  assert.equal(idx.mode,'in-memory-rebuilt-per-request');
  assert.ok(!JSON.stringify(idx).includes('estado confirmado'));
  const initial=packet(project,['--global-policy',globalPolicy]);
  assert.equal(initial.selected[0].path,'docs/pix.md');
  assert.equal(initial.selected[0].sha256,idx.documents[0].sha256);
  assert.equal(initial.selected[0].endLine,2);
  assert.ok(initial.prompt.includes('Require human review'));
  assert.ok(!initial.prompt.includes('React e layout'));
  assert.ok(!initial.prompt.includes('unapproved document'));
  assert.ok(initial.budget.estimatedTokens<=4000);
  assert.equal(initial.budget.utf8Bytes,Buffer.byteLength(initial.prompt));
  assert.equal(kyn(project,['prepare','--task','deduplicacao Pix','--agent','orca','--global-policy',globalPolicy]).stdout,initial.prompt);
  assert.match(kyn(project,['prepare','--task','pix','--max-tokens','5'],undefined,1).stderr,/mandatory/i);
  assert.match(kyn(project,['prepare','--task','pix','--agent','invalid'],undefined,1).stderr,/agent/i);
  assert.match(kyn(project,['prepare','--task','pix','--global-policy',join(root,'missing.md')],undefined,1).stderr,/missing/i);
  for(const agent of ['codex','claude','opencode','generic']) {
    assert.equal(json(project,['prepare','--task','pix','--agent',agent,'--json']).agent,agent);
  }
  const checkpoint=json(project,['handoff','--input','-'],{workflow:'pix',agent:'codex',session:'context-session',objective:'Deduplicate Pix',status:'ready',decisions:[],completed:[],filesChanged:[],checks:[],blockers:[],nextAction:'Review payment events'});
  const spec=json(project,['spec','create','--input','-'],{workflow:'pix',title:'Pix',objective:'Deduplicate payments',criteria:[{id:'test',description:'Payment check',gates:['tests']}]});
  const cross=packet(worker,['--checkpoint',checkpoint.id,'--spec',spec.id]);
  assert.ok(cross.prompt.includes('Review payment events'));
  assert.ok(cross.prompt.includes(spec.id));
  assert.ok(cross.prompt.includes('planned'));
  const unrelated=json(project,['spec','create','--input','-'],{workflow:'menu',title:'Menu',objective:'Improve UI',criteria:[{id:'test',description:'UI check',gates:['tests']}]});
  assert.match(kyn(worker,['prepare','--task','pix','--checkpoint',checkpoint.id,'--spec',unrelated.id],undefined,1).stderr,/different workflows/i);
  writeFileSync(join(worker,'docs/pix.md'),'# Pagamentos\nPix deduplicacao worker novo.\n');
  const changed=packet(worker);
  assert.notEqual(changed.selected[0].sha256,initial.selected[0].sha256);
  assert.ok(changed.prompt.includes('worker novo'));
  assert.ok(packet(project).prompt.includes('estado confirmado'));
  manifest(['docs/ignored.md']);
  assert.match(kyn(project,['index'],undefined,1).stderr,/ignored/i);
  manifest(['docs/missing.md']);
  assert.match(kyn(project,['index'],undefined,1).stderr,/missing/i);
  symlinkSync(globalPolicy,join(project,'docs/link.md'));
  manifest(['docs/link.md']);
  assert.match(kyn(project,['index'],undefined,1).stderr,/symlink/i);
  writeFileSync(join(project,'docs/suspect.md'),'api_key=abcdefghijklmnop');
  manifest(['docs/suspect.md']);
  const rejected=kyn(project,['prepare','--task','pix'],undefined,1);
  assert.match(rejected.stderr,/credential/i);
  assert.ok(!rejected.stderr.includes('abcdefghijklmnop'));
  assert.equal(rejected.stdout,'');
  manifest(['../global.md']);
  assert.match(kyn(project,['index'],undefined,1).stderr,/relative/i);
  console.log('PASS: selective context, provenance, budget, profiles, explicit global policy, scoped handoff/spec, worktree refresh, denied paths and credential tripwire.');
} finally {rmSync(root,{recursive:true,force:true});}
