import { judge, roster } from './roster.mjs';

const sessionCookie = 'class_vote_session';
const sessionLifetime = 7 * 24 * 60 * 60;
const encoder = new TextEncoder();
const voters = [...roster.map(student => ({ ...student, isJudge: false })), { ...judge, isJudge: true }];
const votersById = new Map(voters.map(voter => [voter.id, voter]));
const votersByName = new Map(voters.map(voter => [normalizeName(voter.name), voter]));

function normalizeName(name) {
    return name.normalize('NFKC').trim().replace(/\s*[·・]\s*/gu, '·');
}

function json(data, status = 200, headers = {}) {
    return Response.json(data, {
        status,
        headers: { 'Cache-Control': 'no-store', ...headers }
    });
}

function error(message, status) {
    return json({ error: message }, status);
}

async function readBody(request) {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) {
        return null;
    }

    const data = await request.json().catch(() => null);
    return data !== null && typeof data === 'object' && !Array.isArray(data) ? data : null;
}

function cookieHeader(request, value, lifetime) {
    const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
    return `${sessionCookie}=${value}; Path=/; Max-Age=${lifetime}; HttpOnly; SameSite=Strict${secure}`;
}

function signingKey(secret) {
    return crypto.subtle.importKey(
        'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']
    );
}

async function loginCookie(request, voter, secret) {
    const expires = Math.floor(Date.now() / 1000) + sessionLifetime;
    const payload = `${voter.id}.${expires}`;
    const signature = await crypto.subtle.sign('HMAC', await signingKey(secret), encoder.encode(payload));
    const hex = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
    return cookieHeader(request, `${payload}.${hex}`, sessionLifetime);
}

async function getVoter(request, secret) {
    const entry = request.headers.get('cookie')?.split(';')
        .map(cookie => cookie.trim())
        .find(cookie => cookie.startsWith(`${sessionCookie}=`));
    const match = entry?.slice(sessionCookie.length + 1).match(/^(\d+)\.(\d+)\.([a-f0-9]{64})$/u);
    if (!match) return null;

    const [, id, expires, hex] = match;
    const voter = votersById.get(Number(id));
    if (!voter || Number(expires) <= Math.floor(Date.now() / 1000)) return null;

    const signature = Uint8Array.from(hex.match(/../gu), byte => Number.parseInt(byte, 16));
    const valid = await crypto.subtle.verify(
        'HMAC', await signingKey(secret), signature, encoder.encode(`${id}.${expires}`)
    );
    return valid ? voter : null;
}

async function readState(db, voter) {
    const ballot = await db.prepare('SELECT scores, revision, submitted FROM ballots WHERE voter_id = ?')
        .bind(voter.id).first();
    return {
        voter,
        candidates: roster.filter(candidate => candidate.id !== voter.id),
        minScore: 0,
        maxScore: voter.isJudge ? 10 : 5,
        scores: ballot ? JSON.parse(ballot.scores) : {},
        revision: ballot?.revision ?? 0,
        submitted: ballot?.submitted === 1
    };
}

async function login(request, env) {
    const body = await readBody(request);
    const name = typeof body?.name === 'string' ? normalizeName(body.name) : '';
    const voter = votersByName.get(name);
    if (!voter) return error('请填写名单上的完整姓名。', 400);

    await env.DB.prepare('INSERT INTO ballots (voter_id) VALUES (?) ON CONFLICT (voter_id) DO NOTHING')
        .bind(voter.id).run();
    return json(await readState(env.DB, voter), 200, {
        'Set-Cookie': await loginCookie(request, voter, env.SESSION_SECRET)
    });
}

async function saveScore(body, env, state) {
    if (!Number.isInteger(body.score) || body.score < state.minScore || body.score > state.maxScore) {
        return error(`请选择 ${state.minScore} 到 ${state.maxScore} 分。`, 400);
    }
    if (!state.candidates.some(candidate => candidate.id === body.candidateId)) {
        return error('请选择名单上的其他同学。', 400);
    }
    if (state.submitted) return error('这张选票已经提交。', 409);
    if (body.revision !== state.revision) return error('投票进度已更新，请重试。', 409);

    const nextCandidate = state.candidates.find(candidate => !Object.hasOwn(state.scores, candidate.id));
    if (!Object.hasOwn(state.scores, body.candidateId) && body.candidateId !== nextCandidate?.id) {
        return error('请按名单顺序打分。', 400);
    }

    const scores = { ...state.scores, [body.candidateId]: body.score };
    const result = await env.DB.prepare(`
        UPDATE ballots SET scores = ?, revision = revision + 1
        WHERE voter_id = ? AND revision = ? AND submitted = 0
    `).bind(JSON.stringify(scores), state.voter.id, state.revision).run();
    if (result.meta.changes !== 1) return error('投票进度已更新，请重试。', 409);

    return json({ ...state, scores, revision: state.revision + 1 });
}

async function submit(body, env, state) {
    if (!Number.isInteger(body.revision)) return error('请选择有效的投票进度。', 400);
    if (state.submitted) return json(state);
    if (body.revision !== state.revision) return error('投票进度已更新，请重试。', 409);
    if (state.candidates.some(candidate => !Object.hasOwn(state.scores, candidate.id))) {
        return error('请给每位同学打完分再提交。', 400);
    }

    const result = await env.DB.prepare(`
        UPDATE ballots SET submitted = 1, revision = revision + 1
        WHERE voter_id = ? AND revision = ? AND submitted = 0
    `).bind(state.voter.id, state.revision).run();
    if (result.meta.changes !== 1) return error('投票进度已更新，请重试。', 409);

    return json({ ...state, submitted: true, revision: state.revision + 1 });
}

async function results(db) {
    const { results: ballots } = await db.prepare(`
        SELECT voter_id, scores FROM ballots WHERE submitted = 1 ORDER BY voter_id
    `).all();
    const totals = roster.map(candidate => ({ ...candidate, total: 0, votes: [] }));
    for (const ballot of ballots) {
        const voterId = ballot.voter_id;
        const voter = votersById.get(voterId);
        const voterName = voter?.name ?? `名单第 ${voterId} 位`;
        const scores = JSON.parse(ballot.scores);
        for (const candidate of totals) {
            if (Object.hasOwn(scores, candidate.id)) {
                const score = scores[candidate.id];
                candidate.total += score;
                const vote = { voterId, voterName, score };
                if (voter?.isJudge) vote.isJudge = true;
                candidate.votes.push(vote);
            }
        }
    }
    totals.sort((left, right) => right.total - left.total
        || Number(right.votes.length > 0) - Number(left.votes.length > 0)
        || left.id - right.id);
    let rank = null;
    const ranked = totals.map((candidate, index) => {
        const count = candidate.votes.length;
        if (candidate.total !== totals[index - 1]?.total) rank = index + 1;
        return { ...candidate, count, rank: count ? rank : null };
    });
    return json({ submittedCount: ballots.length, voterCount: voters.length, results: ranked });
}

function clearSession(request) {
    return json({ ok: true }, 200, { 'Set-Cookie': cookieHeader(request, '', 0) });
}

export async function handleApi(request, env) {
    const { pathname } = new URL(request.url);
    const route = `${request.method} ${pathname}`;
    if (request.method === 'POST' && request.headers.get('Sec-Fetch-Site') === 'cross-site') {
        return error('请从投票页面发起操作。', 403);
    }
    if (route === 'POST /api/login') return login(request, env);
    if (pathname === '/api/results' && ['GET', 'HEAD', 'POST'].includes(request.method)) {
        return results(env.DB);
    }
    const leaving = route === 'POST /api/logout';
    if (!['GET /api/session', 'POST /api/score', 'POST /api/submit', 'POST /api/logout'].includes(route)) {
        return error('没有找到此操作。', 404);
    }

    const voter = await getVoter(request, env.SESSION_SECRET);
    if (!voter) return leaving ? clearSession(request) : error('请先用姓名登录。', 401);
    if (route === 'GET /api/session') return json(await readState(env.DB, voter));

    const body = await readBody(request);
    if (!body) return error('请求格式不正确。', 400);
    if (body.voterId !== voter.id) return error('登录姓名已变更，请重新登录。', 409);
    if (leaving) return clearSession(request);
    const state = await readState(env.DB, voter);
    if (route === 'POST /api/score') return saveScore(body, env, state);
    return submit(body, env, state);
}
