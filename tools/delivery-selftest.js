// 交件核验的端到端自检：用确定性夹具检验
// 原有静音保留、两件部分相同、末样点被改、重封装、乱序分件、归属歧义、
// 源不符、配方重建失败，以及“仅完整核验通过才替换当前试听、失败保留旧件”。
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {buildFixtureBundle, challengeRecipe} from './delivery-fixtures.js';
import {verifyDelivery} from '../audio/delivery/verify.js';
import {sha256Hex} from '../audio/delivery/sha256.js';
import {readWavPcm, bytesEqual, wrapPcmWav} from '../audio/delivery/pcm.js';
import {DeliveryStore} from './delivery-store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(here, 'delivery-check.js');

export function readArrayBuffer(file) {
  const buf = readFileSync(file);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function sha256Node(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function runDeliverySelfTest({fixturesDir, verbose = true} = {}) {
  const lines = [];
  const log = line => { lines.push(line); if (verbose) console.log(line); };
  const dir = fixturesDir ?? mkdtempSync(path.join(os.tmpdir(), 'fold-delivery-selftest-'));
  log(`交件核验自检 · 夹具目录 ${dir}`);

  // 0) 自带 SHA-256 与 Node 实现一致（身份指纹可信）。
  assert.equal(sha256Hex(new Uint8Array([...''].map(c => c.charCodeAt(0)))),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  for (const n of [1, 55, 56, 57, 63, 64, 65, 1000, 4096]) {
    const data = new Uint8Array(n);
    for (let i = 0; i < n; i++) data[i] = (i * 31 + 7) & 255;
    assert.equal(sha256Hex(data), sha256Node(data), `SHA-256 在长度 ${n} 上不一致`);
  }
  log('✓ SHA-256 指纹与 Node crypto 一致');

  const b = buildFixtureBundle(dir);
  const {coords} = b;
  assert.match(b.challengeCredential.id, /^[0-9a-f]{16}$/, '凭据编号应为 16 位十六进制');
  assert.notEqual(b.challengeCredential.id, 'e3b0c44298fc1c14', '凭据编号不能是空输入哈希前缀');
  assert.equal(coords.zeroRun.frames, 672, '夹具应构造出 672 帧连续原有静音');
  log(`✓ 夹具就绪：批准成品 ${coords.frames} 帧/${coords.rate} Hz 立体声；原有静音段 ` +
    `[${coords.zeroRun.start},${coords.zeroRun.end}) 共 ${coords.zeroRun.frames} 帧；延迟 ${coords.delayFrames} 帧`);

  const partsArg = list => list.map(p => ({id: p.id, name: p.name, bytes: p.bytes}));

  // 1) 整件模式正例：源与整件均带附加块重封装，PCM 身份不变。
  {
    const report = verifyDelivery({
      credential: b.challengeCredential,
      sourceBytes: readArrayBuffer(path.join(dir, 'whole-ok/source.wav')),
      wholeBytes: readArrayBuffer(path.join(dir, 'whole-ok/delivery.wav')),
    });
    assert.equal(report.verdict, 'verified', report.summary);
    assert.equal(report.source.status, 'match');
    assert.equal(report.rebuild.status, 'ok');
    assert.equal(report.whole.status, 'match');
    assert.ok(report.verifiedWav);
    log('✓ 整件模式通过：重封装附加块（LIST/JUNK）不改变同一 PCM 身份；源锁、配方重建、成品身份三方一致');
  }

  // 2) 分件正例：乱序、首尾零填充（含静音范围）、两件部分相同。
  {
    const report = verifyDelivery({
      credential: b.challengeCredential,
      parts: partsArg(b.challengeParts),
      referenceBytes: b.approvedBytes,
    });
    assert.equal(report.verdict, 'verified', report.summary);
    assert.equal(report.parts.attribution, 'unique', `应唯一归属，实际 ${report.parts.attribution}`);
    assert.equal(report.parts.ranges.length, 6);
    assert.ok(report.parts.ranges.every(r => r.status === 'proven'),
      report.parts.ranges.filter(r => r.status !== 'proven').map(r => `${r.id}:${JSON.stringify(r.diagnosis)}`).join(' '));
    // 每件都按清单上限内的真实填充数恢复裁除量。
    for (const p of b.challengeParts) {
      const row = report.parts.ranges.find(r => r.id === p.rangeId);
      assert.equal(row.assigned.partId, p.id, `${p.file} 归属错误`);
      assert.equal(row.assigned.headPad, p.padHead, `${p.file} 头填充`);
      assert.equal(row.assigned.tailPad, p.padTail, `${p.file} 尾填充`);
    }
    // 重组 PCM 与批准身份完全一致，原有静音逐帧保留。
    const rebuilt = readWavPcm(report.verifiedWav);
    assert.equal(sha256Hex(rebuilt.data), b.challengeCredential.approved.sha256);
    const z = b.challengeRanges[1];
    for (let f = z.start; f < z.end; f++) {
      const off = f * rebuilt.frameBytes;
      for (let k = 0; k < rebuilt.frameBytes; k++)
        assert.equal(rebuilt.data[off + k], 0, `原有静音帧 ${f} 被破坏`);
    }
    // 两件部分相同：alpha(R4) 与 echo(R5) 共享至少 1000 个连续相同帧。
    const shared = report.sharedRuns.find(x =>
      (x.nameA === 'vendor-piece-alpha.wav' && x.nameB === 'vendor-piece-echo.wav') ||
      (x.nameA === 'vendor-piece-echo.wav' && x.nameB === 'vendor-piece-alpha.wav'));
    assert.ok(shared, '应报告 alpha/echo 的部分相同段');
    assert.ok(shared.frames >= 1000, `相同帧段仅 ${shared?.frames}`);
    log(`✓ 分件模式通过：6 个范围各由一件证明、填充对齐全部恢复；原有静音 ${z.end - z.start} 帧保留；` +
      `两件部分相同检出连续 ${shared.frames} 帧（${shared.nameA}↔${shared.nameB}），全段匹配仍唯一`);
  }

  // 3) 归属歧义：两个等长相同范围与两件相同核心 → 多种归属都还原同一获批成品。
  {
    const report = verifyDelivery({
      credential: b.ambiguousCredential,
      parts: partsArg(b.ambiguousParts),
      referenceBytes: b.approvedBytes,
    });
    assert.equal(report.verdict, 'verified', report.summary);
    assert.equal(report.parts.attribution, 'ambiguous');
    assert.ok(report.parts.assignments.length >= 2, '应保留至少两种归属');
    for (const a of report.parts.assignments)
      assert.equal(a.assembledSha256, b.ambiguousCredential.approved.sha256, '每种归属都必须还原获批 PCM');
    assert.ok(report.parts.ranges.every(r => r.status === 'proven'));
    log(`✓ 归属歧义保留：${report.parts.assignments.length} 种范围↔分件对应均重组出同一批准身份，成品仍核验通过`);
  }

  // 4) 末样点被改的分件：R6 无法证明，归类来件不符，其余 5 范围成立。
  let tamperReport;
  {
    tamperReport = verifyDelivery({
      credential: b.challengeCredential,
      sourceBytes: b.sourceBytes,
      parts: partsArg(b.tamperParts),
      referenceBytes: b.approvedBytes,
    });
    assert.equal(tamperReport.verdict, 'failed');
    assert.equal(tamperReport.diagnosis, 'incoming_mismatch', tamperReport.summary);
    assert.equal(tamperReport.source.status, 'match');
    assert.equal(tamperReport.rebuild.status, 'ok');
    const r6 = tamperReport.parts.ranges.find(r => r.id === 'R6');
    assert.equal(r6.status, 'unproven');
    assert.ok(r6.diagnosis && r6.diagnosis.kind === 'modified', JSON.stringify(r6.diagnosis));
    assert.equal(r6.diagnosis.firstFrame,
      b.challengeRanges[5].end - b.challengeRanges[5].start - 1, '差异应定位在范围末帧（段内坐标）');
    assert.equal(r6.diagnosis.globalFirstFrame, b.challengeRanges[5].end - 1, '差异应定位在全件末帧（全局坐标）');
    assert.equal(r6.diagnosis.firstSampleInFrame, 1, '差异应定位在立体声末声道样点');
    assert.equal(tamperReport.parts.ranges.filter(r => r.status === 'proven').length, 5);
    assert.ok(tamperReport.rangeFindings.some(f => f.rangeId === 'R6' && f.reason === 'incoming_mismatch'));
    log(`✓ 末样点被改检出：R6 第 ${r6.diagnosis.firstFrame} 帧第 ${r6.diagnosis.firstSampleInFrame} 样点被改 → ` +
      '来件不符，整体拒绝；其余 5 个范围仍可证明');
  }

  // 5) 整件末样点被改（在副本上篡改，保持共享夹具字节原样）。
  {
    const approvedCopy = b.approvedBytes.slice(0);
    const pcm = readWavPcm(approvedCopy);
    const dv = new DataView(pcm.data.buffer, pcm.data.byteOffset, pcm.data.byteLength);
    const off = pcm.dataLength - 2;
    const v = dv.getInt16(off, true);
    dv.setInt16(off, v < 32767 ? v + 1 : v - 1, true);
    const tamperedWhole = wrapPcmWav({rate: pcm.rate, channels: pcm.channels, data: pcm.data});
    const report = verifyDelivery({
      credential: b.challengeCredential, sourceBytes: b.sourceBytes, wholeBytes: tamperedWhole,
    });
    assert.equal(report.verdict, 'failed');
    assert.equal(report.diagnosis, 'incoming_mismatch');
    assert.equal(report.whole.status, 'mismatch');
    assert.equal(report.whole.firstDifference.frame, coords.frames - 1);
    log('✓ 整件末样点被改检出：指纹不符并定位到末帧末声道');
  }

  // 6) 源换：交回另一份同格式原录音，即使整件仍是批准件，也判源不符。
  {
    const report = verifyDelivery({
      credential: b.challengeCredential,
      sourceBytes: b.otherSourceBytes,
      wholeBytes: b.approvedBytes,
    });
    assert.equal(report.verdict, 'failed');
    assert.equal(report.diagnosis, 'source_mismatch');
    assert.equal(report.source.status, 'mismatch');
    assert.ok(report.source.mismatches.some(m => m.field === 'sha256'));
    assert.equal(report.whole.status, 'match', '来件成品本身仍应与批准身份一致');
    log('✓ 源不符分类正确：另一份原录音的 PCM 身份被锁拦截（成品虽对，源链不完整）');
  }

  // 7) 配方落错：源一致、来件一致，但锁定配方经当前规则重建不出获批 PCM。
  {
    const report = verifyDelivery({
      credential: b.wrongRecipeCredential,
      sourceBytes: b.sourceBytes,
      wholeBytes: b.approvedBytes,
    });
    assert.equal(report.verdict, 'failed');
    assert.equal(report.diagnosis, 'recipe_unbuildable', report.summary);
    assert.equal(report.source.status, 'match');
    assert.equal(report.rebuild.status, 'failed');
    assert.equal(report.whole.status, 'match');
    log('✓ 配方重建失败分类正确：锁定配方 C 路系数落错，当前规则重建指纹≠批准身份');
  }

  // 8) 存档闸门：失败保留旧件；完整核验通过才替换当前试听。
  {
    const storeDir = path.join(dir, 'store');
    const store = new DeliveryStore(storeDir).init();
    const oldState = store.seedCurrent({wavBytes: b.oldApprovedBytes, credentialId: 'old-credential', label: '上一版批准件'});
    const oldHash = oldState.approvedSha256;
    assert.notEqual(oldHash, b.challengeCredential.approved.sha256, '旧件应与新批准件不同');

    const rejected = store.reject({report: tamperReport, submittedLabel: 'tamper-bag'});
    assert.equal(rejected.action, 'kept-previous');
    assert.equal(store.currentState().approvedSha256, oldHash);
    const oldOnDisk = readWavPcm(readArrayBuffer(path.join(storeDir, 'current.wav')));
    assert.equal(sha256Hex(oldOnDisk.data), oldHash);
    log('✓ 失败保留旧件：篡改来件被拒后 current.wav/state 仍指向上一版批准件');

    const okReport = verifyDelivery({
      credential: b.challengeCredential, parts: partsArg(b.challengeParts), referenceBytes: b.approvedBytes,
    });
    assert.equal(okReport.verified, true);
    const state = store.commitVerified({credential: b.challengeCredential, report: okReport,
      wavBytes: okReport.verifiedWav, label: '挑战批批准成品'});
    assert.equal(state.approvedSha256, b.challengeCredential.approved.sha256);
    const nowOnDisk = readWavPcm(readArrayBuffer(path.join(storeDir, 'current.wav')));
    assert.equal(sha256Hex(nowOnDisk.data), b.challengeCredential.approved.sha256);
    log('✓ 完整核验通过后当前试听件才更新为新批准 PCM');
  }

  // 9) CLI 端到端：verify 输出 JSON 且退出码区分通过/拒绝；issue 可建凭据并回验。
  {
    const runCli = args => {
      try {
        const out = execFileSync(process.execPath, [cliPath, ...args], {encoding: 'utf8'});
        return {code: 0, out};
      } catch (e) {
        return {code: e.status ?? 1, out: `${e.stdout?.toString() ?? ''}${e.stderr?.toString() ?? ''}`};
      }
    };
    const ok = runCli(['verify', '--credential', path.join(dir, 'whole-ok/credential.json'),
      '--source', path.join(dir, 'whole-ok/source.wav'), '--whole', path.join(dir, 'whole-ok/delivery.wav')]);
    assert.equal(ok.code, 0, ok.out);
    assert.equal(JSON.parse(ok.out).verdict, 'verified');

    const bad = runCli(['verify', '--credential', path.join(dir, 'tamper/credential.json'),
      '--parts', path.join(dir, 'tamper/parts'), '--reference', path.join(dir, 'tamper/approved.wav')]);
    assert.equal(bad.code, 3, bad.out);
    assert.equal(JSON.parse(bad.out).diagnosis, 'incoming_mismatch');

    writeFileSync(path.join(dir, 'recipe.json'), JSON.stringify(challengeRecipe(), null, 2));
    const issueDir = path.join(dir, 'cli-issue');
    const issued = runCli(['issue', '--source', path.join(dir, 'challenge/source.wav'),
      '--recipe', path.join(dir, 'recipe.json'), '--out', issueDir, '--split-count', '4', '--padding-cap', '32']);
    assert.equal(issued.code, 0, issued.out);
    const issuedCred = JSON.parse(readFileSync(path.join(issueDir, 'credential.json'), 'utf8'));
    assert.equal(issuedCred.split.ranges.length, 4);
    assert.equal(issuedCred.split.paddingCapFrames, 32);
    const recheck = runCli(['verify', '--credential', path.join(issueDir, 'credential.json'),
      '--source', path.join(issueDir, 'source.wav'), '--whole', path.join(issueDir, 'approved.wav')]);
    assert.equal(recheck.code, 0, recheck.out);
    log('✓ CLI 端到端：verify 退出码 0/3 与 JSON 分类正确；issue 签发的凭据可被同一核验链通过');
  }

  log('全部交件核验自检通过。');
  return {dir, lines};
}
