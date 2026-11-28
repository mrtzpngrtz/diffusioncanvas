import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { once } from 'node:events';
import bcrypt from 'bcryptjs';
import { migrateRedisToDisk } from '../scripts/migrate-redis-to-disk.js';

const root = fileURLToPath(new URL('../', import.meta.url));

function makeMockRedis(entries) {
    const store = new Map(Object.entries(entries));
    return {
        async get(key) {
            return store.has(key) ? store.get(key) : null;
        },
        async *scanIterator({ MATCH = '*' } = {}) {
            const prefix = MATCH.endsWith('*') ? MATCH.slice(0, -1) : MATCH;
            const matched = [...store.keys()].filter(k =>
                MATCH.endsWith('*') ? k.startsWith(prefix) : k === MATCH
            );
            for (let i = 0; i < matched.length; i += 2) {
                yield matched.slice(i, i + 2);
            }
        }
    };
}

async function freePort() {
    const server = net.createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}

test('migrateRedisToDisk exports all Redis keys cleanly to disk and preserves media mtimes', async () => {
    const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-migrate-test-'));
    try {
        const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
        const mp4Bytes = Buffer.from('fake-mp4-binary-payload');
        const tsPng = Date.UTC(2026, 2, 15, 10, 30, 0);

        const redisClient = makeMockRedis({
            users: JSON.stringify([{ id: 'user:1', email: 'a@test.local', isAdmin: true, credits: 50 }]),
            settings: JSON.stringify({ modelCosts: { 'flux-2-pro': 5 } }),
            usage: JSON.stringify([{ ts: tsPng, userId: 'user:1', model: 'flux-2-pro', credits: 5, usd: 0.03 }]),
            'api-example': JSON.stringify({ name: 'Starter', publishedAt: '2026-03-15T10:30:00.000Z', state: { nodes: [] } }),
            'boards:user:1': JSON.stringify([
                { id: 'board_alpha', name: 'Alpha', updatedAt: '2026-03-15T10:30:00.000Z', state: { nodes: [{ id: 'legacy' }] } }
            ]),
            'state:board_alpha': JSON.stringify({ nodes: [{ id: 'n1', data: { imageRef: 'img001' } }], connections: [] }),
            'versions:user:1:board_alpha': JSON.stringify([
                { savedAt: '2026-03-14T09:00:00.000Z', state: { nodes: [{ id: 'n0', data: { videoRef: 'vid002' } }] } }
            ]),
            'image:img001': `data:image/png;base64,${pngBytes.toString('base64')}`,
            'image_ts:img001': String(tsPng),
            'image:vid002': `data:video/mp4;base64,${mp4Bytes.toString('base64')}`,
            'image:../evil': 'data:image/png;base64,AA=='
        });

        const dryStats = await migrateRedisToDisk({ redisClient, outDir, dryRun: true, log: () => {} });
        assert.equal(dryStats.users, 1);
        assert.equal(dryStats.boards, 1);
        assert.equal(dryStats.states, 1);
        assert.equal(dryStats.versions, 1);
        assert.equal(dryStats.imagesWritten, 2);
        assert.equal(dryStats.imagesInvalid, 1);
        assert.deepEqual(await fs.readdir(outDir), []);

        const stats = await migrateRedisToDisk({ redisClient, outDir, log: () => {} });
        assert.equal(stats.imagesWritten, 2);
        assert.equal(stats.imagesInvalid, 1);
        assert.ok(stats.diskImageBytes < stats.redisImageBytes);

        assert.equal(JSON.parse(await fs.readFile(path.join(outDir, 'users.json'), 'utf8'))[0].id, 'user:1');
        assert.equal(JSON.parse(await fs.readFile(path.join(outDir, 'settings.json'), 'utf8')).modelCosts['flux-2-pro'], 5);
        assert.equal(JSON.parse(await fs.readFile(path.join(outDir, 'usage.json'), 'utf8')).length, 1);
        assert.equal(JSON.parse(await fs.readFile(path.join(outDir, 'api-example.json'), 'utf8')).name, 'Starter');

        const boards = JSON.parse(await fs.readFile(path.join(outDir, 'boards.json'), 'utf8'));
        assert.equal(boards['user:1'].length, 1);
        assert.equal(boards['user:1'][0].state, undefined);

        const state = JSON.parse(await fs.readFile(path.join(outDir, 'state_board_alpha.json'), 'utf8'));
        assert.equal(state.nodes[0].id, 'n1');

        const versions = JSON.parse(await fs.readFile(path.join(outDir, 'versions_board_alpha.json'), 'utf8'));
        assert.equal(versions[0].state.nodes[0].data.videoRef, 'vid002');

        assert.deepEqual(await fs.readFile(path.join(outDir, 'images', 'img001.png')), pngBytes);
        assert.equal(await fs.readFile(path.join(outDir, 'images', 'img001.mime'), 'utf8'), 'image/png');
        const pngStat = await fs.stat(path.join(outDir, 'images', 'img001.png'));
        assert.ok(Math.abs(pngStat.mtimeMs - tsPng) < 2000);
        assert.deepEqual(await fs.readFile(path.join(outDir, 'images', 'vid002.mp4')), mp4Bytes);

        const rerun = await migrateRedisToDisk({ redisClient, outDir, log: () => {} });
        assert.equal(rerun.imagesWritten, 0);
        assert.equal(rerun.imagesSkipped, 2);
        assert.ok(rerun.skippedFiles >= 4);
    } finally {
        await fs.rm(outDir, { recursive: true, force: true });
    }
});
test('disk storage: DC_DATA_DIR, board delete cleanup, accurate admin storage stats, and safe orphan cleanup', { timeout: 60000 }, async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-disk-storage-test-'));
    let child;
    let output = '';
    try {
        const password = await bcrypt.hash('admin-pass', 4);
        await fs.writeFile(path.join(dataDir, 'users.json'), JSON.stringify([
            { id: 'admin-1', email: 'admin@disk.test', password, provider: 'local', displayName: 'Disk Admin', isAdmin: true, credits: 100 }
        ]));
        await fs.writeFile(path.join(dataDir, 'boards.json'), JSON.stringify({}));
        await fs.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify({}));

        const port = await freePort();
        child = spawn(process.execPath, [path.join(root, 'server.js')], {
            cwd: root,
            env: {
                ...process.env,
                DC_DESKTOP: '',
                DC_DATA_DIR: dataDir,
                REDIS_URL: '',
                PORT: String(port),
                NODE_ENV: 'test',
                SESSION_SECRET: 'disk-storage-test-secret',
                GOOGLE_CLIENT_ID: '',
                GOOGLE_CLIENT_SECRET: '',
                FACEBOOK_APP_ID: '',
                LINKEDIN_CLIENT_ID: ''
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        child.stdout.on('data', chunk => { output += chunk; });
        child.stderr.on('data', chunk => { output += chunk; });

        const base = `http://127.0.0.1:${port}`;
        let ready = false;
        for (let i = 0; i < 400; i++) {
            try { if ((await fetch(`${base}/api/user`)).ok) { ready = true; break; } } catch {}
            if (child.exitCode !== null) throw new Error(`Test server exited: ${output}`);
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.ok(ready, `Server failed to start: ${output}`);

        const loginRes = await fetch(`${base}/auth/local/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'admin@disk.test', password: 'admin-pass' })
        });
        assert.equal(loginRes.status, 200);
        const cookie = loginRes.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');

        const call = (urlPath, { method = 'GET', body } = {}) => fetch(`${base}${urlPath}`, {
            method,
            headers: {
                cookie,
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
            },
            body: body !== undefined ? JSON.stringify(body) : undefined
        });

        const activeId = (await (await call('/api/images', { method: 'POST', body: { data: 'data:image/png;base64,YWN0aXZl' } })).json()).id;
        const versionId = (await (await call('/api/images', { method: 'POST', body: { data: 'data:image/png;base64,dmVyc2lvbg==' } })).json()).id;
        const orphanId = (await (await call('/api/images', { method: 'POST', body: { data: 'data:image/png;base64,b3JwaGFu' } })).json()).id;

        const b1 = await (await call('/api/boards', {
            method: 'POST',
            body: { name: 'Board One', state: { version: '1.0', nodes: [{ id: 'n1', data: { imageRef: versionId } }], connections: [] } }
        })).json();
        await call('/api/boards', {
            method: 'POST',
            body: { id: b1.id, name: 'Board One', state: { version: '1.0', nodes: [{ id: 'n1', data: { imageRef: activeId } }], connections: [] } }
        });
        await new Promise(resolve => setTimeout(resolve, 150));

        const stats = await (await call('/api/admin/storage')).json();
        assert.equal(stats.backend, 'disk');
        assert.equal(stats.dataDir, dataDir);
        assert.equal(stats.mediaCount, 3);
        assert.ok(stats.mediaBytes > 0);
        assert.equal(stats.users[0].boards[0].nodeCount, 1);
        assert.equal(stats.totalBytes, stats.boardBytes + stats.mediaBytes);

        const freshProbe = await (await call('/api/admin/storage/cleanup?dryRun=1', { method: 'POST' })).json();
        assert.equal(freshProbe.orphanCount, 0);

        const oldDate = new Date(Date.now() - 2 * 60 * 60 * 1000);
        await fs.utimes(path.join(dataDir, 'images', `${orphanId}.png`), oldDate, oldDate);

        const agedProbe = await (await call('/api/admin/storage/cleanup?dryRun=1', { method: 'POST' })).json();
        assert.equal(agedProbe.orphanCount, 1);
        assert.equal(agedProbe.referencedCount, 2);

        const cleanupRes = await (await call('/api/admin/storage/cleanup', { method: 'POST' })).json();
        assert.equal(cleanupRes.deletedCount, 1);
        assert.equal(cleanupRes.remainingMedia, 2);
        assert.equal((await call(`/api/images/${orphanId}`)).status, 404);
        assert.equal((await call(`/api/images/${activeId}`)).status, 200);
        assert.equal((await call(`/api/images/${versionId}`)).status, 200);

        assert.equal((await call(`/api/boards/${b1.id}`, { method: 'DELETE' })).status, 200);
        await assert.rejects(fs.access(path.join(dataDir, `state_${b1.id}.json`)));
        await assert.rejects(fs.access(path.join(dataDir, `versions_${b1.id}.json`)));
    } finally {
        if (child && child.exitCode === null) {
            child.kill();
            await once(child, 'exit').catch(() => {});
        }
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});
