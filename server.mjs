import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { handleApi } from './vote.mjs';

const port = Number(process.env.VOTE_PORT ?? 8061);
const host = process.env.VOTE_HOST ?? '0.0.0.0';
const data = process.env.VOTE_DATA_DIR ?? new URL('./data/', import.meta.url);
const assets = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/ballot-glass.webp', ['ballot-glass.webp', 'image/webp']],
    ['/results', ['results.html', 'text/html; charset=utf-8']],
    ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
    ['/results.css', ['results.css', 'text/css; charset=utf-8']],
    ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
    ['/results.js', ['results.js', 'text/javascript; charset=utf-8']]
]);

function dataPath(name) {
    return data instanceof URL ? new URL(name, data) : join(data, name);
}

function getSessionSecret() {
    const file = dataPath('session.key');
    try {
        writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
    } catch (error) {
        if (error.code !== 'EEXIST') throw error;
    }
    const secret = readFileSync(file, 'utf8').trim();
    if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('会话密钥文件格式有误。');
    return secret;
}

mkdirSync(data, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(dataPath('ballots.sqlite'));
db.exec('PRAGMA busy_timeout = 4000; PRAGMA journal_mode = WAL;');
db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));

const env = {
    SESSION_SECRET: getSessionSecret(),
    DB: {
        prepare(sql) {
            const statement = db.prepare(sql);
            return {
                bind(...values) {
                    return {
                        first: () => statement.get(...values),
                        all: () => ({ results: statement.all(...values) }),
                        run: () => ({ meta: { changes: Number(statement.run(...values).changes) } })
                    };
                },
                all: () => ({ results: statement.all() })
            };
        }
    }
};

const securityHeaders = {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
};

function errorResponse(status, error) {
    return Response.json({ error }, { status });
}

async function send(response, outgoing, head = false) {
    const headers = { ...securityHeaders, ...Object.fromEntries(response.headers) };
    const buffer = Buffer.from(await response.arrayBuffer());
    outgoing.writeHead(response.status, { ...headers, 'Content-Length': buffer.length });
    outgoing.end(head ? undefined : buffer);
}

async function readRequest(incoming) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of incoming) {
        bytes += chunk.length;
        if (bytes > 4096) return null;
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

async function route(incoming) {
    const origin = new URL(`http://${incoming.headers.host ?? `127.0.0.1:${port}`}`).origin;
    const url = new URL(incoming.url, origin);
    if (url.origin !== origin) return errorResponse(400, '请求地址无效。');
    if (!['GET', 'HEAD', 'POST'].includes(incoming.method)) {
        return errorResponse(405, '请求方式无效。');
    }
    if (url.pathname.startsWith('/api/')) {
        const isPost = incoming.method === 'POST';
        if (isPost && incoming.headers.origin && incoming.headers.origin !== origin) {
            return errorResponse(403, '请从投票页面发起操作。');
        }
        const body = isPost ? await readRequest(incoming) : undefined;
        if (body === null) return errorResponse(413, '请求内容过大。');
        const request = new Request(url, { method: incoming.method, headers: incoming.headers, body });
        return handleApi(request, env);
    }

    if (incoming.method === 'POST') return errorResponse(405, '请求方式无效。');
    const asset = assets.get(url.pathname);
    if (!asset) return errorResponse(404, '页面不存在。');
    const [file, type] = asset;
    const content = readFileSync(new URL(`./public/${file}`, import.meta.url));
    return new Response(content, { headers: { 'Content-Type': type } });
}

const server = createServer(async (incoming, outgoing) => {
    try {
        await send(await route(incoming), outgoing, incoming.method === 'HEAD');
    } catch (error) {
        console.error(error);
        if (!outgoing.headersSent && !outgoing.destroyed) {
            await send(errorResponse(500, '服务暂时不可用，请稍后重试。'), outgoing);
        }
    }
});

server.listen(port, host, () => {
    console.log(`投票服务监听 ${host}:${port}`);
    console.log(`本机投票：http://127.0.0.1:${port}/`);
    console.log(`本机统计：http://127.0.0.1:${port}/results`);
});
