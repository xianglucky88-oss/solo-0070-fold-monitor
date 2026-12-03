#!/usr/bin/env node
// 交件凭据核验命令行：
//   node tools/delivery-check.js selftest [--fixtures DIR]
//       运行含原有静音/两件部分相同/末样点被改的完整自检与断言。
//   node tools/delivery-check.js demo [DIR]
//       生成可检查的夹具树到 DIR（默认 build/delivery-demo）并打印核验结论。
//   node tools/delivery-check.js verify --credential C.json
//       [--source S.wav] [--whole W.wav] [--parts F|DIR ...]
//       [--reference A.wav] [--store DIR]
//       输出 JSON 报告；通过退出码 0，核验失败退出码 3，用法/IO 错误退出码 1。
//   node tools/delivery-check.js issue --source S.wav --recipe R.json --out DIR
//       [--split-count N] [--boundaries a,b,c] [--padding-cap N]
//       签发凭据并写出 credential.json / approved.wav / source.wav。
import {readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, copyFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runDeliverySelfTest} from './delivery-selftest.js';
import {buildFixtureBundle} from './delivery-fixtures.js';
import {verifyDelivery} from '../audio/delivery/verify.js';
import {createCredential, buildApprovedWav} from '../audio/delivery/credential.js';
import {DeliveryStore} from './delivery-store.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = {_: [], flags: {}};
  const setFlag = (key, value) => {
    if (value === true) { args.flags[key] = true; return; }
    const previous = args.flags[key];
    if (previous === undefined) args.flags[key] = value;
    else if (Array.isArray(previous)) previous.push(value);
    else args.flags[key] = [previous, value];
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) setFlag(key, true);
      else { setFlag(key, next); i++; }
    } else args._.push(token);
  }
  return args;
}

function readArrayBuffer(file) {
  const buf = readFileSync(file);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function expandParts(values) {
  const files = [];
  for (const value of values ?? []) {
    const st = statSync(value);
    if (st.isDirectory()) {
      for (const name of readdirSync(value).sort())
        if (/\.wav$/i.test(name)) files.push(path.join(value, name));
    } else files.push(value);
  }
  return files;
}

function stripForJson(report) {
  const copy = {...report};
  delete copy.verifiedWav; // ArrayBuffer 不进入 JSON；需要试听件可用 --store 落盘
  return copy;
}

function commandSelftest(flags) {
  const fixturesDir = typeof flags['fixtures'] === 'string' ? flags['fixtures'] : undefined;
  const result = runDeliverySelfTest({fixturesDir, verbose: true});
  console.log(`\n夹具与报告保留在：${result.dir}`);
}

function commandDemo(args) {
  const dir = args._[1] ?? flagsValue(args.flags, 'fixtures') ??
    path.join(here, '..', 'build', 'delivery-demo');
  mkdirSync(dir, {recursive: true});
  const bundle = buildFixtureBundle(dir);
  console.log(`演示夹具树已生成：${dir}`);
  console.log('  challenge/   挑战包（静音范围 + 部分相同两件 + 乱序无编号分件）');
  console.log('  tamper/      末样点被改的来件包');
  console.log('  whole-ok/    重封装整件正例');
  console.log('  ambiguous/   归属歧义包');
  console.log('  source-swap/ 源换包；recipe-wrong/ 配方落错包；old-store/ 旧件');
  const report = verifyDelivery({
    credential: bundle.challengeCredential,
    parts: bundle.challengeParts.map(p => ({id: p.id, name: p.name, bytes: p.bytes})),
    referenceBytes: bundle.approvedBytes,
  });
  console.log('\n挑战包核验结果：', report.verdict, '/', report.diagnosis);
  console.log(report.summary);
  const tamper = verifyDelivery({
    credential: bundle.challengeCredential,
    sourceBytes: bundle.sourceBytes,
    parts: bundle.tamperParts.map(p => ({id: p.id, name: p.name, bytes: p.bytes})),
    referenceBytes: bundle.approvedBytes,
  });
  console.log('篡改包核验结果：', tamper.verdict, '/', tamper.diagnosis, '—', tamper.summary);
  return 0;
}

function flagsValue(flags, key) { return typeof flags[key] === 'string' ? flags[key] : undefined; }

function commandVerify(flags) {
  const credentialPath = flags.credential;
  if (!credentialPath || typeof credentialPath !== 'string')
    throw new Error('verify 需要 --credential <credential.json>');
  const credential = JSON.parse(readFileSync(credentialPath, 'utf8'));
  const input = {credential};
  if (flags.source) input.sourceBytes = readArrayBuffer(flags.source);
  if (flags.whole) input.wholeBytes = readArrayBuffer(flags.whole);
  const partFiles = expandParts(Array.isArray(flags.parts) ? flags.parts
    : flags.parts ? [flags.parts] : []);
  if (partFiles.length)
    input.parts = partFiles.map((file, i) => ({
      id: path.basename(file), name: path.basename(file), bytes: readArrayBuffer(file),
    }));
  if (flags.reference) input.referenceBytes = readArrayBuffer(flags.reference);

  let store = null;
  if (flags.store) {
    store = new DeliveryStore(flags.store).init();
    if (!input.referenceBytes) {
      const archived = path.join(flags.store, 'approved.wav');
      try { input.referenceBytes = readArrayBuffer(archived); } catch { /* 无归档参考 */ }
    }
  }

  const report = verifyDelivery(input);
  let storeAction = null;
  if (store) {
    if (report.verified && report.verifiedWav) {
      const state = store.commitVerified({
        credential, report, wavBytes: report.verifiedWav,
        label: path.basename(credentialPath),
      });
      storeAction = {action: 'updated', current: state};
    } else {
      storeAction = store.reject({report, submittedLabel: path.basename(credentialPath)});
    }
  }
  const output = stripForJson(report);
  if (storeAction) output.store = storeAction;
  console.log(JSON.stringify(output, null, 2));
  if (report.verified) return 0;
  return 3;
}

function commandIssue(flags) {
  const sourcePath = flags.source;
  const recipePath = flags.recipe;
  const outDir = flags.out;
  if (!sourcePath || !recipePath || !outDir)
    throw new Error('issue 需要 --source <source.wav> --recipe <recipe.json> --out <dir>');
  const recipe = JSON.parse(readFileSync(recipePath, 'utf8'));
  const sourceBytes = readArrayBuffer(sourcePath);
  const split = {};
  if (flags.boundaries) split.boundaries = String(flags.boundaries).split(',').map(Number);
  else if (flags['split-count']) split.count = Number(flags['split-count']);
  const paddingCapFrames = flags['padding-cap'] ? Number(flags['padding-cap']) : 0;
  const credential = createCredential({sourceBytes, recipe, split, paddingCapFrames});
  mkdirSync(outDir, {recursive: true});
  writeFileSync(path.join(outDir, 'credential.json'), JSON.stringify(credential, null, 2));
  copyFileSync(sourcePath, path.join(outDir, 'source.wav'));
  // 用同一当前规则路径写出批准 WAV，供整件模式回验。
  const {approvedBytes} = buildApprovedWav(sourceBytes, recipe);
  writeFileSync(path.join(outDir, 'approved.wav'), Buffer.from(approvedBytes));
  console.log(JSON.stringify({
    ok: true, credential: path.join(outDir, 'credential.json'),
    approved: path.join(outDir, 'approved.wav'), source: path.join(outDir, 'source.wav'),
    credentialId: credential.id, ranges: credential.split.ranges.map(r => ({id: r.id, start: r.start, end: r.end})),
  }, null, 2));
  return 0;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] ?? 'selftest';
  try {
    let code = 0;
    if (command === 'selftest') commandSelftest(args.flags);
    else if (command === 'demo') code = commandDemo(args);
    else if (command === 'verify') code = commandVerify(args.flags);
    else if (command === 'issue') code = commandIssue(args.flags);
    else throw new Error(`未知命令 ${command}。可用：selftest | demo | verify | issue`);
    process.exitCode = code;
  } catch (error) {
    console.error(`错误：${error.message}`);
    process.exitCode = 1;
  }
}

main();
