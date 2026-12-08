import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { once } from 'node:events';
import bcrypt from 'bcryptjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function freePort() {
    const server = net.createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}

async function snapshot(dir) {
    const result = {};
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
        const filename = path.join(dir, item.name);
        if (item.isDirectory()) result[item.name] = await snapshot(filename);
        else result[item.name] = await fs.readFile(filename, 'utf8');
    }
    return result;
}

test('live Express API mode: own provider keys, no persistence, isolated jobs, and account regression', { timeout: 60000 }, async () => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-api-mode-test-'));
    let child;
    let output = '';
    try {
        for (const name of ['package.json', 'server.js', 'auth.js', 'jwt-auth.js', 'storage.js', 'api-mode.js', 'index.html', 'modules', 'providers', 'workflows']) {
            await fs.cp(path.join(root, name), path.join(temp, name), { recursive: true });
        }
        await fs.symlink(path.join(root, 'node_modules'), path.join(temp, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
        await fs.mkdir(path.join(temp, 'data'));
        const password = await bcrypt.hash('test-password', 4);
        await fs.writeFile(path.join(temp, 'data', 'users.json'), JSON.stringify([
            { id: 'account-user', email: 'test@example.test', password, provider: 'local', displayName: 'Account user', isAdmin: false, credits: 20 },
            { id: 'admin-user', email: 'admin@example.test', password, provider: 'local', displayName: 'Admin', isAdmin: true, credits: 20 }
        ]));
        await fs.writeFile(path.join(temp, 'data', 'settings.json'), JSON.stringify({ modelCosts: { 'gemini-3.1-flash-image': 4 } }));
        const port = await freePort();
        const providerLog = path.join(temp, 'provider.log');
        child = spawn(process.execPath, ['--import', pathToFileURL(path.join(root, 'tests', 'fixtures', 'providers.js')).href, path.join(temp, 'server.js')], {
            cwd: temp,
            env: { ...process.env, DC_DESKTOP: '', DC_DATA_DIR: '', NODE_ENV: 'test', PORT: String(port), SESSION_SECRET: 'test-only-secret', REDIS_URL: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', FACEBOOK_APP_ID: '', LINKEDIN_CLIENT_ID: '', DC_PROVIDER_LOG: providerLog,
                GOOGLE_API_KEY: 'host-google', OPENAI_API_KEY: 'host-openai', BFL_API_KEY: 'host-bfl', OPENROUTER_API_KEY: 'host-openrouter', REPLICATE_API_TOKEN: 'host-replicate' },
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
        assert.ok(ready, `Test server did not become ready: ${output}`);
        await new Promise(resolve => setTimeout(resolve, 100));
        const call = (route, { token, cookie, body, method = 'GET' } = {}) => fetch(base + route, {
            method,
            headers: { ...(token ? { 'X-Api-Session': token } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {})
        });
        const login = await call('/auth/local/login', { method: 'POST', body: { email: 'test@example.test', password: 'test-password' } });
        assert.equal(login.status, 200, output);
        const loginBody = await login.json();
        assert.equal(loginBody.user.password, undefined, 'Password hash must never be exposed');
        const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
        assert.equal((await (await call('/api/user', { cookie })).json()).user.password, undefined);
        // Non-admin user cannot access admin endpoints, feedback agent, or overwrite another user's board id
        assert.equal((await call('/api/feedback', { cookie, method: 'POST', body: { title: 't', description: 'd', runAgent: true } })).status, 403);
        assert.equal((await call('/api/images', { cookie, method: 'POST', body: { data: 'data:image/svg+xml;base64,PHN2Zz4=' } })).status, 400);
        assert.equal((await call('/api/api-mode', { method: 'POST', body: { apiKeys: { googleApiKey: 12 } } })).status, 400);
        const ownKeys = { googleApiKey: 'own-google', openaiApiKey: 'own-openai', bflApiKey: 'own-bfl', openrouterApiKey: 'own-openrouter', replicateApiToken: 'own-replicate' };
        const created = await call('/api/api-mode', { method: 'POST', cookie, body: {} });
        assert.equal(created.status, 200);
        assert.equal(created.headers.get('set-cookie'), null);
        assert.equal(created.headers.get('cache-control'), 'no-store');
        const { token, user } = await created.json();
        assert.equal(user.isAdmin, false);
        assert.equal(user.isApiMode, true);
        assert.equal((await call('/api/api-example')).status, 401);
        assert.equal(await (await call('/api/api-example', { token })).json(), null);
        const adminLogin = await call('/auth/local/login', { method: 'POST', body: { email: 'admin@example.test', password: 'test-password' } });
        const adminCookie = adminLogin.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
        const image = 'data:image/png;base64,aW1hZ2U=';
        const video = 'data:video/mp4;base64,dmlkZW8=';
        const imageRef = (await (await call('/api/images', { cookie: adminCookie, method: 'POST', body: { data: image } })).json()).id;
        const videoRef = (await (await call('/api/images', { cookie: adminCookie, method: 'POST', body: { data: video } })).json()).id;
        const sourceState = { version: '1.0', nodes: [
            { id: 'node-0', type: 'result', position: { x: 0, y: 0 }, data: { imageRef, prompt: 'Public example' } },
            { id: 'node-1', type: 'videoresult', position: { x: 450, y: 0 }, data: { videoRef } }
        ], connections: [] };
        const sourceBoard = await (await call('/api/boards', { cookie: adminCookie, method: 'POST', body: { name: 'Image and video example', state: sourceState } })).json();
        assert.ok(sourceBoard.id);
        for (const options of [{}, { cookie }, { token, cookie: adminCookie }]) {
            assert.equal((await call('/api/api-example', { ...options, method: 'POST', body: { boardId: sourceBoard.id } })).status, 403);
            assert.equal((await call('/api/api-example', { ...options, method: 'DELETE' })).status, 403);
        }
        const otherBoard = await (await call('/api/boards', { cookie, method: 'POST', body: { name: 'Private', state: sourceState } })).json();
        assert.equal((await call('/api/boards', { cookie: adminCookie, method: 'POST', body: { id: otherBoard.id, name: 'Hijacked', state: sourceState } })).status, 403);
        assert.equal((await call('/api/boards', { cookie, method: 'POST', body: { id: '../escape', name: 'Bad', state: sourceState } })).status, 400);
        // Admin settings never leak raw API keys and admin users list never leaks password hashes
        const adminSettings = await (await call('/api/admin/settings', { cookie: adminCookie })).json();
        assert.equal(adminSettings.apiKeys?.openaiApiKey || '', '');
        const adminUsers = await (await call('/api/admin/users', { cookie: adminCookie })).json();
        assert.ok(adminUsers.every(u => u.password === undefined));
        assert.equal((await call('/api/api-example', { cookie: adminCookie, method: 'POST', body: { boardId: otherBoard.id } })).status, 404);
        assert.equal((await call('/api/api-example', { cookie: adminCookie, method: 'POST', body: { boardId: sourceBoard.id } })).status, 200);
        const exampleResponse = await call('/api/api-example', { token });
        assert.equal(exampleResponse.headers.get('cache-control'), 'no-store');
        assert.equal(exampleResponse.headers.get('set-cookie'), null);
        const example = await exampleResponse.json();
        assert.equal(example.name, sourceBoard.name);
        assert.equal(example.state.nodes[0].data.imageData, image);
        assert.equal(example.state.nodes[1].data.videoData, video);
        assert.equal(example.state.nodes[0].data.imageRef, null);
        assert.equal(example.state.nodes[1].data.videoRef, null);
        assert.deepEqual(await (await call(`/api/boards/${sourceBoard.id}`, { cookie: adminCookie })).json(), sourceState);
        assert.equal((await call(`/api/images/${imageRef}`, { token, cookie: adminCookie })).status, 403);
        assert.equal((await call(`/api/boards/${sourceBoard.id}`, { token, cookie: adminCookie })).status, 403);
        const broken = await (await call('/api/boards', { cookie: adminCookie, method: 'POST', body: { name: 'Broken', state: { version: '1.0', nodes: [{ data: { imageRef: 'missing' } }] } } })).json();
        assert.equal((await call('/api/api-example', { cookie: adminCookie, method: 'POST', body: { boardId: broken.id } })).status, 400);
        assert.deepEqual(await (await call('/api/api-example', { token })).json(), example);
        const before = await snapshot(path.join(temp, 'data'));
        assert.equal((await (await call('/api/user', { token, cookie })).json()).user.id, user.id);
        const noKey = await call('/api/generate', { token, method: 'POST', body: { model: 'gemini-3.1-flash-image', prompt: 'No keys yet' } });
        assert.equal(noKey.status, 500);
        assert.equal((await call('/api/api-mode', { token, method: 'PUT', body: { apiKeys: ownKeys } })).status, 200);
        assert.equal((await (await call('/api/user', { token })).json()).user.id, user.id);
        for (const route of ['/api/boards', '/api/images', '/api/admin/settings', '/api/feedback', '/api/user/delete', '/api/agent/tasks', '/api/share/access/123']) {
            for (const method of ['GET', 'POST', 'DELETE']) assert.equal((await call(route, { token, cookie, method, body: method === 'POST' ? { state: 'private' } : undefined })).status, 403, route);
        }
        assert.equal((await call('/api/generate', { method: 'POST', body: { prompt: 'no auth' } })).status, 401);
        for (const model of ['gemini-nano-banana-3', 'gemini-3.1-flash-image', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2-2026-04-21', 'gpt-image-1.5', 'flux-2-pro']) {
            const payload = { model, prompt: 'PRIVATE_TEST_PROMPT', aspectRatio: '16:9', resolution: 'hd', outputFormat: 'png', quality: 'xhigh', complexity: 'medium' };
            const res = await call('/api/generate', { token, method: 'POST', body: payload });
            assert.equal(res.status, 200, await res.clone().text());
            const data = await res.json();
            assert.ok(data.image.startsWith('data:image/'));
            assert.equal(data.creditsRemaining, undefined);
        }
        // Nano Banana 3 supports 8K and 4:5 natively on generateContent
        const nb3Res = await call('/api/generate', {
            token, method: 'POST',
            body: { model: 'gemini-nano-banana-3', prompt: 'PRIVATE_TEST_PROMPT', aspectRatio: '4:5', resolution: '8k', outputFormat: 'png' }
        });
        assert.equal(nb3Res.status, 200, await nb3Res.clone().text());
        assert.ok((await nb3Res.json()).image.startsWith('data:image/'));
        // Dedicated Nano Banana 3 Interactions API endpoint across all 5 modes
        const nb3Alpha = await call('/api/nano-banana-3', {
            token, method: 'POST',
            body: { mode: 'alpha', prompt: 'PRIVATE_TEST_PROMPT', background: 'transparent', aspectRatio: '1:1', resolution: 'hd', outputFormat: 'jpg', thinkingLevel: 'medium' }
        });
        assert.equal(nb3Alpha.status, 200, await nb3Alpha.clone().text());
        assert.ok((await nb3Alpha.json()).image.startsWith('data:image/png;base64,'));

        const nb3Decompose = await call('/api/nano-banana-3', {
            token, method: 'POST',
            body: { mode: 'decompose', prompt: 'Decompose into 3 layers', images: ['data:image/png;base64,' + 'A'.repeat(2.5 * 1024 * 1024)], resolution: 'hd', thinkingLevel: 'high' }
        });
        assert.equal(nb3Decompose.status, 200, await nb3Decompose.clone().text());
        const nb3DecomposeData = await nb3Decompose.json();
        assert.equal(nb3DecomposeData.images.length, 3);

        const nb3Mask = await call('/api/nano-banana-3', {
            token, method: 'POST',
            body: { mode: 'mask', prompt: 'PRIVATE_TEST_PROMPT', images: ['data:image/png;base64,aW1hZ2U='], maskImage: 'data:image/png;base64,bWFzaw==', resolution: 'hd' }
        });
        assert.equal(nb3Mask.status, 200, await nb3Mask.clone().text());

        const nb3Upscale = await call('/api/nano-banana-3', {
            token, method: 'POST',
            body: { mode: 'upscale', images: ['data:image/png;base64,aW1hZ2U='], resolution: '8k', outputFormat: 'png' }
        });
        assert.equal(nb3Upscale.status, 200, await nb3Upscale.clone().text());

        const nb3Svg = await call('/api/nano-banana-3', {
            token, method: 'POST',
            body: { mode: 'svg', prompt: 'PRIVATE_TEST_PROMPT', aspectRatio: '3:4', resolution: 'hd' }
        });
        assert.equal(nb3Svg.status, 200, await nb3Svg.clone().text());
        const nb3SvgData = await nb3Svg.json();
        assert.ok(nb3SvgData.svg.includes('<svg'));
        assert.ok(nb3SvgData.image.startsWith('data:image/png;base64,'));
        // Multi-image edit on GPT Image 2.6 Sunburst hits /images/edits
        const editRes = await call('/api/generate', {
            token, method: 'POST',
            body: {
                model: 'gpt-image-2.6-sunburst',
                prompt: 'PRIVATE_TEST_PROMPT',
                images: ['data:image/png;base64,aW1hZ2U=', 'data:image/png;base64,aW1hZ2U='],
                aspectRatio: 'original', sourceWidth: 1920, sourceHeight: 1080,
                resolution: '4k', outputFormat: 'webp', quality: 'max', complexity: 'low'
            }
        });
        assert.equal(editRes.status, 200, await editRes.clone().text());
        assert.ok((await editRes.json()).image.startsWith('data:image/webp;base64,'));
        const chat = await call('/api/chat', { token, method: 'POST', body: { model: 'openai/gpt-4o-mini', messages: [{ role: 'user', text: 'Private chat' }] } });
        assert.equal(chat.status, 200);
        assert.equal((await chat.json()).text, 'Mock assistant reply');
        const second = await (await call('/api/api-mode', { method: 'POST', body: { apiKeys: { googleApiKey: 'second-google' } } })).json();
        for (const model of ['gpt-image-2.6-sunburst', 'gpt-image-2-2026-04-21', 'flux-2-pro']) {
            const missing = await call('/api/generate', { token: second.token, cookie, method: 'POST', body: { model, prompt: 'Missing key' } });
            assert.equal(missing.status, 500);
        }
        assert.equal((await call('/api/chat', { token: second.token, method: 'POST', body: { model: 'openai/gpt-4o-mini', messages: [{ text: 'Missing key' }] } })).status, 500);
        for (const [route, body, resultField] of [
            ['/api/generate-video', { model: 'bytedance/seedance-2.0', prompt: 'Private video' }, 'video'],
            ['/api/generate-3d', { model: 'fishwowater/trellis2', image: 'data:image/png;base64,aW1hZ2U=' }, 'modelData']
        ]) {
            const submitted = await call(route, { token, method: 'POST', body });
            assert.equal(submitted.status, 202, await submitted.clone().text());
            const { jobId, cost } = await submitted.json();
            assert.equal(cost, 0);
            assert.equal((await call(`/api/video-jobs/${jobId}`, { token: second.token })).status, 404);
            let completed;
            for (let i = 0; i < 100; i++) {
                completed = await (await call(`/api/video-jobs/${jobId}`, { token })).json();
                if (['completed', 'failed'].includes(completed.status)) break;
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            assert.equal(completed.status, 'completed', JSON.stringify(completed));
            assert.ok(completed[resultField]);
            assert.equal((await call(`/api/video-jobs/${jobId}`, { token })).status, 404);
        }
        assert.deepEqual(await snapshot(path.join(temp, 'data')), before, 'API mode changed persistent data');
        const providerCalls = (await fs.readFile(providerLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        const nb3Calls = providerCalls.filter(c => c.url.includes('/models/gemini-nano-banana-3:generateContent'));
        assert.equal(nb3Calls.length, 2);
        assert.equal(nb3Calls[0].body.generationConfig.imageConfig.imageSize, '2K');
        assert.equal(nb3Calls[0].body.generationConfig.imageConfig.aspectRatio, '16:9');
        assert.equal(nb3Calls[1].body.generationConfig.imageConfig.imageSize, '8K');
        assert.equal(nb3Calls[1].body.generationConfig.imageConfig.aspectRatio, '4:5');
        const nb3Interactions = providerCalls.filter(c => c.url.includes('/v1beta/interactions'));
        assert.equal(nb3Interactions.length, 5);
        assert.equal(nb3Interactions[0].body.response_format.background, 'transparent');
        assert.equal(nb3Interactions[0].body.response_format.mime_type, 'image/png');
        assert.equal(nb3Interactions[1].body.generation_config.thinking_level, 'high');
        assert.equal(nb3Interactions[2].body.input[0].annotations[0].reference_type, 'base_image');
        assert.equal(nb3Interactions[2].body.input[1].annotations[0].reference_type, 'mask');
        assert.equal(nb3Interactions[3].body.generation_config.image_config.task, 'upscale');
        assert.equal(nb3Interactions[3].body.response_format.image_size, '8K');
        assert.equal(nb3Interactions[4].body.generation_config.image_config.task, 'svg_layering');
        const openaiGen = providerCalls.filter(c => c.url.endsWith('/images/generations'));
        assert.equal(openaiGen.length, 6);
        const sunburstGen = openaiGen.find(c => c.body?.model === 'gpt-image-2.6-sunburst');
        assert.equal(sunburstGen.body.quality, 'xhigh');
        assert.equal(sunburstGen.body.complexity, 'medium');
        assert.equal(sunburstGen.body.output_format, 'png');
        assert.notEqual(sunburstGen.body.size, '1024x1024');
        const gpt15Gen = openaiGen.find(c => c.body?.model === 'gpt-image-1.5');
        assert.equal(gpt15Gen.body.quality, 'high');
        assert.equal(gpt15Gen.body.complexity, undefined);
        assert.equal(gpt15Gen.body.size, '1536x1024');
        assert.ok(providerCalls.some(c => c.url.endsWith('/images/edits')));
        for (const key of Object.values(ownKeys)) assert.ok(providerCalls.some(call => call.key.includes(key)), `Key not used: ${key}`);
        assert.ok(providerCalls.every(call => !call.key.includes('host-')));
        assert.ok(!output.includes('PRIVATE_TEST_PROMPT'));
        assert.ok(!output.includes('own-google'));
        assert.equal((await call('/api/api-mode', { token, method: 'PUT', body: { apiKeys: {} } })).status, 200);
        assert.equal((await call('/api/generate', { token, method: 'POST', body: { model: 'gemini-3.1-flash-image', prompt: 'Removed keys' } })).status, 500);
        assert.equal((await call('/api/api-mode', { token, method: 'DELETE' })).status, 204);
        assert.equal((await call('/api/user', { token, cookie })).status, 401, 'Ended session must not fall back to account cookie');
        const accountUser = await (await call('/api/user', { cookie })).json();
        assert.equal(accountUser.user.id, 'account-user');
        const accountImage = await call('/api/generate', { cookie, method: 'POST', body: { model: 'gemini-3.1-flash-image', prompt: 'Account generation' } });
        assert.equal(accountImage.status, 200, await accountImage.clone().text());
        const expectedCredits = 20 - JSON.parse(before['settings.json']).modelCosts['gemini-3.1-flash-image'];
        assert.equal((await accountImage.json()).creditsRemaining, expectedCredits);
        const after = await snapshot(path.join(temp, 'data'));
        assert.equal(JSON.parse(after['users.json'])[0].credits, expectedCredits);
        assert.equal((await call('/api/api-example', { cookie: adminCookie, method: 'DELETE' })).status, 204);
        assert.equal(await (await call('/api/api-example', { token: second.token })).json(), null);
        assert.deepEqual(await (await call(`/api/boards/${sourceBoard.id}`, { cookie: adminCookie })).json(), sourceState);
        await call('/api/api-mode', { token: second.token, method: 'DELETE' });
    } finally {
        if (child && child.exitCode === null) {
            const exit = once(child, 'exit');
            child.kill();
            await exit;
        }
        await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
});