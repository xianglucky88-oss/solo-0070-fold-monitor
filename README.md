# 折声监听台

载入多声道录音，给每路设置左右系数、延迟和静音，比较折叠结果并试听。波形、电平峰值、相关性及兼容性汇集在同一份下混结果中。

## 运行

需要 Node.js 20 或更高版本以及支持 ES Modules 的浏览器。项目可以在 Linux 上构建，应用使用浏览器本地计算。包无第三方依赖，构建无需从外网下载软件包。

```sh
npm run build
npm start
```

打开 `http://127.0.0.1:8070`。环境变量 `PORT` 和 `HOST` 可指定监听端口和地址。初次打开即可使用内置示例。

## 输入和使用

输入是标准 RIFF 的 PCM16 WAV，1、2、4 或 6 声道，8–96 kHz，最长 20 秒。四声道用 `L/R/Ls/Rs`，六声道用 `L/R/C/LFE/Ls/Rs`，由声道数选定。可先用内置 48 kHz 样音试用。

系数范围为 −2 至 2，延迟为 0–100 毫秒并取整到样点。峰值保护测量样点幅度，采用全交付统一增益。导出仍为 PCM16 WAV，采样率沿用输入。

## 交件凭据核验

供应商可能把混音 WAV 重封装（增减 LIST/JUNK 等附加块）或拆成无编号分件回传。项目内置一套不依赖第三方包的交件凭据核验链（`audio/delivery/`），把三类问题分开：

- **源不符 `source_mismatch`**：回传原录音的采样率、声道顺序、PCM 帧数或 data 块 PCM 身份与凭据锁定不一致（源被换）。
- **配方重建失败 `recipe_unbuildable`**：源锁一致，但用凭据锁定的实际矩阵、样点延迟、静音、折叠方式与峰值限额，经当前规则（`renderMix` + PCM16 编码）重建不出凭据记录的批准成品 PCM（配方落错或规则漂移）。
- **来件不符 `incoming_mismatch`**：源与配方链可重建获批 PCM，但回传整件或分件重组后的 PCM 身份与批准成品不同（成品被改、分件缺失或末样点被改）。

凭据（`createCredential`）锁定：原录音 `{rate, layout, channelOrder, frames, sha256}`、完整配方与编译后的实际矩阵（每路系数、延迟毫秒/样点、静音、尾长）、折叠规则（立体声/单声道与 0.5 系数）、峰值限额（dB、保护开关、幅度上限）、批准成品的实际 PCM 身份（data 载荷 SHA-256、格式、峰值），以及 `split.ranges`——一组从 0 到批准帧数首尾相接的分件帧范围，每段带分段 PCM 身份；`split.paddingCapFrames` 是每件每边可裁除的全声道零帧上限。**普通附加块变化不影响同一 PCM 的身份。**

分件核验规则：每件必须与某范围在“裁除首尾不超过上限的全声道零帧”后逐字节等于该批准分段；枚举全部范围↔分件完美归属（每范围恰由一件证明、每件至多用一次），并把每种归属重组后与批准整体身份核对。分件可乱序；整段静音加零填充可能产生多种等价裁齐，但只要范围↔分件配对唯一，归属仍唯一；若多种配对都能还原同一获批成品，报告保留全部归属（`attribution:"ambiguous"`），成品仍判核验通过。无法形成完美归属时，报告用最大匹配逐范围标出可证明的健康范围，并对未证明范围给出最近差异定位（如被改的全件帧/样点坐标）。

只有 `verdict:"verified"` 的成品才进入当前试听；CLI 配合 `--store DIR` 时，通过才原子替换 `current.wav`/`state.json`，失败只追加 `attempts.jsonl` 台账并保留旧件。浏览器页面底部的「交件凭据核验」面板使用同一核心，可载入凭据/源/整件/多选分件/归档旧件查看报告并试听通过件，也可用当前矩阵签发凭据。

### 命令

```sh
npm run delivery          # 运行完整自检：生成确定性夹具并断言全部情形
npm run delivery:demo     # 在 build/delivery-demo 生成可检查的夹具树并打印结论
node tools/preview-check.js delivery   # 作为第五/六项流程检查接入既有检查器
```

`tools/delivery-check.js` 还提供：

```sh
# 用原录音 + 配方 JSON 签发凭据与批准 WAV（可指定等分数/切点/零帧上限）
node tools/delivery-check.js issue --source source.wav --recipe recipe.json \
  --out cred-dir --split-count 6 --padding-cap 64

# 整件模式（退出码：0 通过；3 核验失败；1 用法/IO 错误）
node tools/delivery-check.js verify --credential cred-dir/credential.json \
  --source source.wav --whole delivery.wav

# 无编号分件模式（--parts 可重复，值可以是文件或目录；可选归档旧件作逐段参考）
node tools/delivery-check.js verify --credential cred.json \
  --parts vendor-a.wav --parts parts-dir --reference approved.wav --store store-dir
```

自检夹具包含任务要求的全部检验现象：一段 672 帧的**原有静音**（带首尾零填充仍精确归位、逐帧保留）、两件共享 **1012 个连续相同帧**的**部分相同**分件（全段匹配仍唯一）、一个**末样点被改 +1** 的来件（定位到全件末帧末声道并拒绝），另有重封装附加块、乱序、等段重复导致的**归属歧义**、源换包、配方系数落错包以及旧件存档闸门测试。
