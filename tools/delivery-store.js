// 交件存档（仅 Node/CLI 使用）：保存凭据、批准旧件与“当前试听件”指针。
// 只有完整核验通过的来件才会覆盖 current.wav/state.json；失败只追加尝试台账，
// 旧件原样保留。
import {mkdirSync, readFileSync, writeFileSync, appendFileSync, renameSync} from 'node:fs';
import path from 'node:path';
import {sha256Hex} from '../audio/delivery/sha256.js';

export class DeliveryStore {
  constructor(dir) {
    this.dir = dir;
    this.currentWav = path.join(dir, 'current.wav');
    this.stateFile = path.join(dir, 'state.json');
    this.ledger = path.join(dir, 'attempts.jsonl');
  }

  init() {
    mkdirSync(this.dir, {recursive: true});
    return this;
  }

  // 预置旧件（测试/首次建仓）。
  seedCurrent({wavBytes, credentialId = null, label = 'previous-approved', at = new Date().toISOString()}) {
    writeFileSync(this.currentWav, Buffer.from(wavBytes));
    const state = {
      label, credentialId, approvedSha256: sha256Hex(new Uint8Array(wavBytes).subarray(44)),
      updatedAt: at, seeded: true,
    };
    writeFileSync(this.stateFile, JSON.stringify(state, null, 2));
    return state;
  }

  currentState() {
    try { return JSON.parse(readFileSync(this.stateFile, 'utf8')); }
    catch { return null; }
  }

  currentWavBytes() {
    try { return readFileSync(this.currentWav); } catch { return null; }
  }

  appendAttempt(entry) {
    appendFileSync(this.ledger, JSON.stringify({at: new Date().toISOString(), ...entry}) + '\n');
  }

  // 核验通过：原子替换当前试听件与状态。
  commitVerified({credential, report, wavBytes, label}) {
    const tmpWav = this.currentWav + '.tmp';
    const tmpState = this.stateFile + '.tmp';
    writeFileSync(tmpWav, Buffer.from(wavBytes));
    renameSync(tmpWav, this.currentWav);
    const state = {
      label: label ?? `verified-${credential.id}`,
      credentialId: credential.id,
      approvedSha256: credential.approved.sha256,
      verifiedAt: new Date().toISOString(),
      mode: report.reasons?.[0] === 'verified' ? 'verified' : report.diagnosis,
      attribution: report.parts?.attribution ?? 'whole',
      assignmentCount: report.parts?.assignmentCount ?? 0,
    };
    writeFileSync(tmpState, JSON.stringify(state, null, 2));
    renameSync(tmpState, this.stateFile);
    this.appendAttempt({action: 'updated', credentialId: credential.id,
      diagnosis: report.diagnosis, summary: report.summary});
    return state;
  }

  // 核验失败：不动 current.wav/state，只记台账。
  reject({report, submittedLabel}) {
    this.appendAttempt({action: 'kept-previous', submittedLabel: submittedLabel ?? null,
      diagnosis: report.diagnosis, reasons: report.reasons, summary: report.summary,
      unprovenRanges: report.rangeFindings?.map(f => f.rangeId) ?? []});
    return {action: 'kept-previous', current: this.currentState()};
  }
}
