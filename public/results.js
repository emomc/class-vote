const status = document.querySelector('#results-status');
const progress = document.querySelector('#results-progress');
const error = document.querySelector('#results-error');
const actions = document.querySelector('#result-actions');
const refresh = document.querySelector('#refresh');
const exportButton = document.querySelector('#export');
const leaderboard = document.querySelector('#leaderboard');
const rows = document.querySelector('#result-rows');
const countNote = document.querySelector('#vote-count-note');
const dialog = document.querySelector('#vote-dialog');
const detailTitle = document.querySelector('#detail-title');
const detailSummary = document.querySelector('#detail-summary');
const detailBody = document.querySelector('#detail-body');
let detailTrigger;
let pressedBackdrop = false;
let report = null;

function averageFor({ total, count }, empty = '—') {
  return count ? (total / count).toFixed(2) : empty;
}

function metric(className, label, value) {
  const wrapper = document.createElement('span');
  wrapper.className = `result-metric ${className}`;
  const heading = document.createElement('span');
  heading.className = 'metric-label';
  heading.textContent = label;
  const number = document.createElement('span');
  number.textContent = value;
  wrapper.append(heading, number);
  return wrapper;
}

function voteDetails(candidate) {
  if (candidate.votes.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'vote-empty';
    empty.textContent = '暂时没有收到评分。';
    return empty;
  }

  const table = document.createElement('table');
  table.setAttribute('aria-label', `${candidate.name}的评分明细`);
  const headings = table.createTHead().insertRow();
  for (const label of ['投票人', '给出的分数']) {
    const heading = document.createElement('th');
    heading.scope = 'col';
    heading.textContent = label;
    headings.append(heading);
  }
  const body = table.createTBody();
  const rankedVotes = [...candidate.votes].sort((a, b) => b.score - a.score || a.voterId - b.voterId);
  for (const { voterName, score, isJudge } of rankedVotes) {
    const row = body.insertRow();
    const voterCell = row.insertCell();
    voterCell.textContent = voterName;
    if (isJudge) {
      const role = document.createElement('span');
      role.className = 'detail-voter-role';
      role.textContent = '评委';
      voterCell.append(' ', role);
    }
    row.insertCell().textContent = `${score} 分`;
  }
  return table;
}

function showDetails(candidate, maxVotes, trigger) {
  if (dialog.open) return;
  detailTrigger = trigger;
  detailTitle.textContent = candidate.name;
  detailSummary.textContent = `总分 ${candidate.total} 分 · 已收 ${candidate.count} / ${maxVotes} 票`;
  detailBody.replaceChildren(voteDetails(candidate));
  dialog.showModal();
  detailBody.scrollTop = 0;
}

function closeDetails() {
  if (!dialog.open || dialog.classList.contains('is-closing')) return;
  dialog.classList.add('is-closing');
  const animation = dialog.getAnimations?.().find(item => item.animationName === 'result-dialog-out');
  if (animation) animation.finished.then(() => dialog.close(), () => dialog.close());
  else dialog.close();
}

function resultRow(candidate, maxVotes) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'leaderboard-summary';
  const { rank, name, total, count } = candidate;
  button.dataset.rank = rank ?? '';
  const average = averageFor(candidate);
  const position = rank === null ? '暂无排名' : `第 ${rank} 名`;
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-label', `${position}，${name}，总分 ${total} 分，已收 ${count} / ${maxVotes} 票，平均分 ${average}，查看评分明细`);
  const person = document.createElement('strong');
  person.className = 'result-person';
  person.textContent = name;
  const affordance = document.createElement('span');
  affordance.className = 'detail-link';
  affordance.textContent = '明细';
  affordance.setAttribute('aria-hidden', 'true');
  button.append(
    metric('result-rank', '排名', rank ?? '—'), person, metric('result-total', '总分', total),
    metric('result-count', '票数', `${count} / ${maxVotes}`), metric('result-average', '平均分', average), affordance
  );
  button.addEventListener('click', () => showDetails(candidate, maxVotes, button));
  item.append(button);
  return item;
}

function render(data) {
  report = data;
  const maxVotes = Math.max(0, data.voterCount - 1);
  rows.replaceChildren(...data.results.map(candidate => resultRow(candidate, maxVotes)));
  countNote.textContent = `全班和评委都提交后，每位同学会收到 ${maxVotes} 票。`;
  status.textContent = `已提交 ${data.submittedCount} / ${data.voterCount} 人`;
  progress.max = data.voterCount || 1;
  progress.value = data.submittedCount;
  progress.hidden = false;
  actions.hidden = false;
  exportButton.disabled = false;
  leaderboard.hidden = false;
}

async function loadResults() {
  error.textContent = '';
  refresh.disabled = true;
  refresh.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch('/api/results');
    if (!response.ok) throw new Error();
    render(await response.json());
  } catch {
    if (!report) {
      status.textContent = '';
      actions.hidden = false;
      exportButton.disabled = true;
    }
    error.textContent = '暂时无法读取结果，请重试。';
  } finally {
    refresh.disabled = false;
    refresh.removeAttribute('aria-busy');
  }
}

document.querySelector('#close-details').addEventListener('click', closeDetails);
dialog.addEventListener('pointerdown', event => { pressedBackdrop = event.target === dialog; });
dialog.addEventListener('click', event => {
  if (pressedBackdrop && event.target === dialog) closeDetails();
});
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeDetails();
});
dialog.addEventListener('close', () => {
  dialog.classList.remove('is-closing');
  const target = detailTrigger?.isConnected ? detailTrigger : refresh;
  target.focus({ preventScroll: true });
  detailTrigger = undefined;
});
refresh.addEventListener('click', () => void loadResults());
exportButton.addEventListener('click', () => {
  const records = [
    ['排名', '序号', '姓名', '总分', '收到票数', '平均分'],
    ...report.results.map(candidate => [candidate.rank ?? '', candidate.id, candidate.name, candidate.total, candidate.count, averageFor(candidate, '')]),
  ];
  const csv = records.map(record => record.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = '网络2601班投票结果.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

void loadResults();
