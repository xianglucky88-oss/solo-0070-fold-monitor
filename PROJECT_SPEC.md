# 折声监听台产品规格

导入同源多声道 PCM，按明确输入布置、监听矩阵、路由增益和样点延迟生成立体声或单声道交付并测量兼容性。

浏览器入口为 `web/app.js`，负责绑定交互和更新结果。`audio/` 按各自业务职责组织计算模块。`server/` 只提供构建后的静态文件。`tools/build.js` 将可发布文件写入 `dist/`。用户导入的数据由浏览器处理。

## 工作流

| 操作 | 结果 | 边界行为 | 单独执行的流程检查 |
| --- | --- | --- | --- |
| 解码并解释原始声道 | 读取格式与采样，按布置显示各声道峰值 | 截断和格式不符报错 | `node tools/preview-check.js input` |
| 设置路由时移 | 把毫秒变成整数样点并合成左右声道 | 延迟样点产生错误会错移脉冲及文件尾 | `node tools/preview-check.js delay` |
| 检查折叠兼容 | 先合成一对声道再折为单声道并报告相关性 | 左右反相时监测到抵消 | `node tools/preview-check.js fold` |
| 限制样点峰值 | 以交付波形峰值计算全局增益并复测 | 浓缩合成造成超限时增益保护生效 | `node tools/preview-check.js protect` |
| 编码试听结果 | 将当前交付内容编码，回读声道/帧数 | 错误文件头或声道交错会破坏回读 | `node tools/preview-check.js export` |
| 长节目分段交付 | 流式解析 ≤512 MiB PCM16 WAV，两趟分段测量/编码，按矩阵与全篇唯一增益出件并经本地写入入口保存 | 任意分段大小须与小文件路径逐字节相同；跨边界样点错位、尾部多延、末尾大峰不影响开头增益、单声道未按折叠峰、取消/截断/保存失败未标失败或清除历史交付均为不通过 | `node tools/preview-check.js long`、`node tools/preview-check.js long-policy`、`node tools/long-check.js` |

可运行 `node tools/preview-check.js` 一次检查上表全部操作。数据合同和显示限制见 `README.md`。
