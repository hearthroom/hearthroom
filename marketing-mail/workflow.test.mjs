import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('行銷郵件獨立驗證與部署，公開站 CI 略過郵件改動',()=>{
 const mail=readFileSync(new URL('../.github/workflows/marketing-mail.yml',import.meta.url),'utf8');
 assert.match(mail,/working-directory: marketing-mail/);assert.match(mail,/npm ci/);assert.match(mail,/npm test/);assert.match(mail,/npm run build/);assert.match(mail,/npm run deploy/);
 assert.match(mail,/github.event_name != 'pull_request'/);assert.match(mail,/fetch-depth: 0/);assert.doesNotMatch(mail,/continue-on-error/);
 const site=readFileSync(new URL('../.github/workflows/public-site.yml',import.meta.url),'utf8');
 for (const trigger of ['push', 'pull_request']) {
   const block = site.split('\n  ' + trigger + ':\n')[1]?.split(/\n  \S/)[0] ?? '';
   assert.match(block, /paths-ignore:[^\n]*'marketing-mail\/\*\*'/, trigger);
   assert.match(block, /paths-ignore:[^\n]*'\.github\/workflows\/marketing-mail\.yml'/, trigger);
 }
});
test('Worker disables automatic invocation logs to keep envelope metadata out of logs',()=>{
 const config=readFileSync(new URL('./wrangler.toml',import.meta.url),'utf8');
 assert.match(config,/\[observability.logs\][\s\S]*invocation_logs\s*=\s*false/);
});
