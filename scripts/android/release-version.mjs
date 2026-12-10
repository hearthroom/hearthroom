import {appendFileSync, readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const config = JSON.parse(readFileSync(new URL('../../android/release-config.json', import.meta.url)));

export function releaseVersion(runNumber, offset = config.releaseRunNumberOffset) {
  const run = Number(runNumber);
  const sequence = offset + run;
  const versionCode = 10000 + sequence;
  if (!Number.isSafeInteger(run) || run < 1 || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(versionCode) || versionCode > 2100000000) {
    throw new Error('Invalid Android release version');
  }
  return {versionName: `1.0.${sequence}`, versionCode};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {versionName, versionCode} = releaseVersion(process.env.GITHUB_RUN_NUMBER);
  appendFileSync(process.env.GITHUB_OUTPUT, `name=${versionName}\ncode=${versionCode}\n`);
}
