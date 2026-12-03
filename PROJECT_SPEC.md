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
| 确认版/候选 A/B 匹配 | 冻结确认版的声道、保护与尾部；两版按各自路由渲染，按用户圈选段的逐声道逐样点平方均值匹配，只衰减较高一版 | 参照段越界报错；一侧全静音时不匹配并说明；匹配只作用于试听 | `node tools/preview-check.js ab` |
| 20 ms A/B 切换 | 从同一源样点时刻继续，交叉淡化；单声道复制到两耳；超过较短版本末尾为静音；淡化中回切从当前增益继续 | 声源切换递增播放世代，旧异步播放不得发声；新候选重新确认后才可下载 | `node tools/ab-player-check.js`、`node tools/app-smoke.js` |

可运行 `node tools/preview-check.js` 一次检查原有操作及 A/B 匹配；`npm test` 会继续运行播放器时序与浏览器绑定冒烟检查。数据合同和显示限制见 `README.md`。
