function row(file) {
  const li = document.createElement('li');
  const status = file.ambiguous
    ? `并列解释 · 仅交付共同前缀 ${file.frames} 帧，其余 ${file.pending} 帧待证`
    : file.truncated
      ? `末尾 data 截断 · 交付 ${file.frames} 帧`
      : `交付 ${file.frames} 帧`;
  li.textContent = `${file.name} · ${file.channels} 声道 ${file.rate} Hz · ${status}`;
  return li;
}

export function showRescueReport(node, batch) {
  const head = document.createElement('p');
  head.textContent = batch.profile
    ? `采用写入配置 ${batch.profile}（解释参考记录 ${batch.score} 条）。`
    : `配置并列（各解释 ${batch.score} 条参考），仅交付所有最优解释共同确认的前缀。`;
  const list = document.createElement('ul');
  list.replaceChildren(...batch.files.map(row));
  node.replaceChildren(head, list);
}

export function showRescueFailure(node, failure) {
  const head = document.createElement('p');
  head.textContent = '本批无法合法解释，已保留上一批可用制品。冲突位置：';
  const list = document.createElement('ul');
  list.replaceChildren(...failure.files.map(file => {
    const li = document.createElement('li');
    li.textContent = `${file.name}：${file.conflicts.join('；')}`;
    return li;
  }));
  node.replaceChildren(head, list);
}

export function rescueSummary(batch) {
  const f = batch.files[0];
  return `${batch.label} · ${f.rate} Hz · 共同确认前缀 ${f.frames} 帧`;
}
