const byId = (id) => document.getElementById(id);
const views = {
  loading: byId("loading-view"),
  login: byId("login-view"),
  vote: byId("vote-view"),
  done: byId("done-view"),
};
const nameInput = byId("name");
const ballot = byId("ballot-form");
const scoreOptions = byId("score-options");
const scoreGrid = ballot.querySelector(".score-grid");
const scoreInputs = Array.from(ballot.elements.score);
const previousButton = byId("previous");
const nextButton = byId("next");
const logoutButton = byId("logout");
const doneButton = byId("done-button");
const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
const errors = {
  login: byId("login-error"),
  vote: byId("vote-error"),
  done: byId("done-error"),
};
const identityChanged = "此浏览器的登录姓名已切换，请重新输入自己的姓名。";

let state;
let step = 0;
let currentView = "loading";
let busy = false;

async function request(path, body) {
  let response;
  try {
    response = await fetch(path, body === undefined ? undefined : {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("无法连接投票服务器，请稍后重试。");
  }

  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    const error = new Error(data?.error || "暂时无法完成此操作，请重试。");
    error.status = response.status;
    throw error;
  }
  return data;
}

function showView(nextView) {
  currentView = nextView;
  for (const [name, section] of Object.entries(views)) section.hidden = name !== nextView;
  byId("identity").hidden = nextView !== "vote";
  byId("results-link").hidden = nextView !== "login" && nextView !== "done";
}

function showLogin(message = "", focus = false) {
  state = undefined;
  nameInput.value = "";
  errors.login.textContent = message;
  showView("login");
  if (focus) nameInput.focus();
}

function setBusy(value) {
  busy = value;
  byId("login-button").disabled = value;
  nameInput.readOnly = value;
  logoutButton.disabled = value;
  doneButton.disabled = value;
  previousButton.disabled = value;
  scoreOptions.disabled = value;
  nextButton.disabled = value || !ballot.elements.score.value;
}

function firstUnscoredStep() {
  const index = state.candidates.findIndex(({ id }) => !Object.hasOwn(state.scores, id));
  return index === -1 ? state.candidates.length - 1 : index;
}

function renderBallot() {
  const candidate = state.candidates[step];
  const total = state.candidates.length;
  const minScore = state.minScore ?? 1;
  const maxScore = state.maxScore ?? 5;
  const isJudge = state.voter.isJudge === true;
  const rated = state.candidates.filter(({ id }) => Object.hasOwn(state.scores, id)).length;
  const progress = byId("progress");
  const candidateName = byId("candidate-name");
  const changingCandidate = currentView === "vote" && candidateName.textContent !== candidate.name;
  progress.max = total;
  progress.value = rated;
  byId("progress-label").textContent = `${rated} / ${total}`;
  byId("candidate-order").textContent = `名单第 ${candidate.id} 位`;
  candidateName.textContent = candidate.name;
  if (changingCandidate && !motionPreference.matches) {
    for (const animation of candidateName.getAnimations?.() ?? []) animation.cancel();
    candidateName.animate?.(
      [{ opacity: 0.35, transform: "translateY(7px)" }, { opacity: 1, transform: "translateY(0)" }],
      { duration: 240, easing: "cubic-bezier(.2,.7,.25,1)" },
    );
  }
  byId("voter-name").textContent = state.voter.name;
  byId("voter-name").title = `投票人：${state.voter.name}`;
  byId("voter-role").hidden = !isJudge;
  byId("score-legend").textContent = isJudge ? `选择分数（满分 ${maxScore} 分）` : "选择分数";
  scoreGrid.classList.toggle("score-grid-judge", isJudge);

  for (const input of scoreInputs) {
    const score = Number(input.value);
    const available = score >= minScore && score <= maxScore;
    input.parentElement.hidden = !available;
    input.disabled = !available;
    input.checked = available && score === state.scores[candidate.id];
  }
  previousButton.hidden = step === 0;
  byId("next-label").textContent = step === total - 1 ? "提交投票" : "下一位";
  errors.vote.textContent = "";
  showView("vote");
  setBusy(busy);
}

function showState({ resume = false, focus = true } = {}) {
  if (state.submitted) {
    byId("done-summary").textContent = `${state.voter.name}，你的评分已保存。`;
    errors.done.textContent = "";
    showView("done");
    if (focus) byId("done-title").focus();
    return;
  }

  if (state.candidates.length === 0) {
    showLogin("名单上暂时没有可评分的同学。");
    return;
  }

  if (resume) step = firstUnscoredStep();
  renderBallot();
  if (focus) byId("candidate-name").focus();
}

async function recoverVote(error) {
  if (error.status === 401) {
    showLogin("登录已过期，请重新输入姓名。", true);
    return;
  }

  if (error.status !== 409) {
    errors.vote.textContent = error.message;
    return;
  }

  try {
    const latest = await request("/api/session");
    if (latest.voter.id !== state.voter.id) {
      showLogin(identityChanged, true);
      return;
    }
    state = latest;
    showState({ resume: true });
    if (currentView === "vote") errors.vote.textContent = "已同步最新投票进度，请继续。";
  } catch (refreshError) {
    if (refreshError.status === 401) showLogin("登录已过期，请重新输入姓名。", true);
    else errors.vote.textContent = refreshError.message;
  }
}

nameInput.addEventListener("input", () => { errors.login.textContent = ""; });

byId("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;

  const name = nameInput.value.trim();
  if (!name) {
    errors.login.textContent = "请输入姓名。";
    nameInput.focus();
    return;
  }

  errors.login.textContent = "";
  setBusy(true);
  try {
    state = await request("/api/login", { name });
    showState({ resume: true });
  } catch (error) {
    errors.login.textContent = error.message;
    nameInput.focus();
  } finally {
    setBusy(false);
  }
});

ballot.addEventListener("change", () => {
  errors.vote.textContent = "";
  nextButton.disabled = busy || !ballot.elements.score.value;
});

previousButton.addEventListener("click", () => {
  if (busy || step === 0) return;
  step -= 1;
  showState();
});

ballot.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;

  const selection = ballot.elements.score.value;
  if (selection === "") return;
  const score = Number(selection);

  const candidateId = state.candidates[step].id;
  const voterId = state.voter.id;
  errors.vote.textContent = "";
  setBusy(true);
  try {
    if (state.scores[candidateId] !== score) {
      state = await request("/api/score", { voterId, candidateId, score, revision: state.revision });
    }
    if (step === state.candidates.length - 1) {
      state = await request("/api/submit", { voterId, revision: state.revision });
    } else {
      step += 1;
    }
    showState();
  } catch (error) {
    await recoverVote(error);
  } finally {
    setBusy(false);
  }
});

async function logout() {
  if (busy) return;

  setBusy(true);
  errors[currentView].textContent = "";
  try {
    await request("/api/logout", { voterId: state.voter.id });
    showLogin("", true);
  } catch (error) {
    if (error.status === 401) showLogin("", true);
    else if (error.status === 409) showLogin(identityChanged, true);
    else errors[currentView].textContent = error.message;
  } finally {
    setBusy(false);
  }
}

logoutButton.addEventListener("click", logout);
doneButton.addEventListener("click", logout);

try {
  state = await request("/api/session");
  showState({ resume: true, focus: false });
} catch (error) {
  showLogin(error.status === 401 ? "" : error.message);
}
