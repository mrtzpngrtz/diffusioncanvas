#!/usr/bin/env node
import 'dotenv/config';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { createClient } from 'redis';
import { ALLOWED_BLOB_MIMES, SAFE_BOARD_ID_RE, SAFE_IMAGE_ID_RE } from '../storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_OUT_DIR = process.env.DC_DATA_DIR
    ? path.resolve(process.env.DC_DATA_DIR)
    : path.join(__dirname, '..', 'data');

let tmpSeq = 0;

async function writeAtomic(file, content, encoding) {
    const tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`;
    try {
        if (encoding) await fs.writeFile(tmp, content, encoding);
        else await fs.writeFile(tmp, content);
        await fs.rename(tmp, file);
    } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
    }
}

async function fileExists(file) {
    try {
        await fs.access(file);
        return true;
    } catch {
        return false;
    }
}

async function readJSON(file, fallback) {
    try {
        return JSON.parse(await fs.readFile(file, 'utf-8'));
    } catch {
        return fallback;
    }
}

async function* iterKeys(redis, match) {
    for await (const step of redis.scanIterator({ MATCH: match, COUNT: 200 })) {
        const batch = Array.isArray(step) ? step : [step];
        for (const key of batch) {
            yield String(key);
        }
    }
}

function fmtBytes(b) {
    if (b < 1024) return `${b} B`;
    if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
    if (b < 1073741824) return `${(b / 1048576).toFixed(2)} MB`;
    return `${(b / 1073741824).toFixed(2)} GB`;
}

/**
 * Copy all Diffusion Canvas data from Redis to local disk storage (read-only on Redis).
 * Safe to re-run: existing files are skipped unless `force: true` is passed.
 */
export async function migrateRedisToDisk({
    redisClient,
    outDir = DEFAULT_OUT_DIR,
    dryRun = false,
    force = false,
    log = console.log
}) {
    if (!redisClient) throw new Error('redisClient is required');

    const stats = {
        outDir,
        dryRun,
        users: 0,
        settings: false,
        usage: 0,
        apiExample: false,
        boardOwners: 0,
        boards: 0,
        states: 0,
        versions: 0,
        imagesWritten: 0,
        imagesSkipped: 0,
        imagesInvalid: 0,
        redisImageBytes: 0,
        diskImageBytes: 0,
        skippedFiles: 0,
        warnings: []
    };

    const imagesDir = path.join(outDir, 'images');
    if (!dryRun) {
        await fs.mkdir(imagesDir, { recursive: true });
    }

    async function writeJsonFile(file, value) {
        if (!force && await fileExists(file)) {
            stats.skippedFiles++;
            return false;
        }
        if (!dryRun) {
            await writeAtomic(file, JSON.stringify(value, null, 2), 'utf-8');
        }
        return true;
    }

    // 1. Single-key JSON stores
    const usersRaw = await redisClient.get('users');
    if (usersRaw) {
        const users = JSON.parse(usersRaw);
        stats.users = Array.isArray(users) ? users.length : 0;
        await writeJsonFile(path.join(outDir, 'users.json'), users);
    }

    const settingsRaw = await redisClient.get('settings');
    if (settingsRaw) {
        const settings = JSON.parse(settingsRaw);
        stats.settings = true;
        await writeJsonFile(path.join(outDir, 'settings.json'), settings);
    }

    const usageRaw = await redisClient.get('usage');
    if (usageRaw) {
        const usage = JSON.parse(usageRaw);
        stats.usage = Array.isArray(usage) ? usage.length : 0;
        await writeJsonFile(path.join(outDir, 'usage.json'), usage);
    }

    const apiExampleRaw = await redisClient.get('api-example');
    if (apiExampleRaw) {
        const example = JSON.parse(apiExampleRaw);
        stats.apiExample = true;
        await writeJsonFile(path.join(outDir, 'api-example.json'), example);
    }

    // 2. Per-user board metadata (boards:<userId> → boards.json)
    const boardsFile = path.join(outDir, 'boards.json');
    const existingBoards = force ? {} : await readJSON(boardsFile, {});
    const allBoards = { ...existingBoards };
    const embeddedStates = new Map();

    for await (const key of iterKeys(redisClient, 'boards:*')) {
        const userId = key.slice('boards:'.length);
        if (!userId) continue;
        const raw = await redisClient.get(key);
        if (!raw) continue;
        let list;
        try {
            list = JSON.parse(raw);
        } catch (err) {
            stats.warnings.push(`Invalid JSON in ${key}: ${err.message}`);
            continue;
        }
        if (!Array.isArray(list)) continue;

        const cleaned = [];
        for (const board of list) {
            if (!board || typeof board !== 'object') continue;
            const { state, ...meta } = board;
            cleaned.push(meta);
            if (state !== undefined && board.id && SAFE_BOARD_ID_RE.test(board.id)) {
                embeddedStates.set(board.id, state);
            }
        }
        if (force || !allBoards[userId]) {
            allBoards[userId] = cleaned;
        } else {
            const seen = new Set(allBoards[userId].map(b => b.id));
            for (const b of cleaned) {
                if (!seen.has(b.id)) allBoards[userId].push(b);
            }
        }
        stats.boardOwners++;
        stats.boards += cleaned.length;
    }

    if (stats.boardOwners > 0 && !dryRun) {
        await writeAtomic(boardsFile, JSON.stringify(allBoards, null, 2), 'utf-8');
    }
    // 3. Per-board state (state:<boardId> → state_<boardId>.json)
    for await (const key of iterKeys(redisClient, 'state:*')) {
        const boardId = key.slice('state:'.length);
        if (!SAFE_BOARD_ID_RE.test(boardId)) {
            stats.warnings.push(`Skipping unsafe state key: ${key}`);
            continue;
        }
        const raw = await redisClient.get(key);
        if (!raw) continue;
        let parsed;
        try {
            parsed = JSON.parse(raw);
        } catch (err) {
            stats.warnings.push(`Invalid JSON in ${key}: ${err.message}`);
            continue;
        }
        const wrote = await writeJsonFile(path.join(outDir, `state_${boardId}.json`), parsed);
        if (wrote) stats.states++;
        embeddedStates.delete(boardId);
    }

    // Any legacy embedded states from boards:* that didn't have a separate state:* key
    for (const [boardId, state] of embeddedStates.entries()) {
        const wrote = await writeJsonFile(path.join(outDir, `state_${boardId}.json`), state);
        if (wrote) stats.states++;
    }

    // 4. Board version history (versions:<userId>:<boardId> → versions_<boardId>.json)
    for await (const key of iterKeys(redisClient, 'versions:*')) {
        const lastColon = key.lastIndexOf(':');
        if (lastColon <= 'versions:'.length - 1) {
            stats.warnings.push(`Skipping malformed versions key: ${key}`);
            continue;
        }
        const boardId = key.slice(lastColon + 1);
        if (!SAFE_BOARD_ID_RE.test(boardId)) {
            stats.warnings.push(`Skipping unsafe versions key: ${key}`);
            continue;
        }
        const raw = await redisClient.get(key);
        if (!raw) continue;
        let parsed;
        try {
            parsed = JSON.parse(raw);
        } catch (err) {
            stats.warnings.push(`Invalid JSON in ${key}: ${err.message}`);
            continue;
        }
        const wrote = await writeJsonFile(path.join(outDir, `versions_${boardId}.json`), parsed);
        if (wrote) stats.versions++;
    }
    // 5. Media blobs (image:<id> + image_ts:<id> → images/<id>.<ext> + images/<id>.mime)
    for await (const key of iterKeys(redisClient, 'image:*')) {
        const id = key.slice('image:'.length);
        if (!SAFE_IMAGE_ID_RE.test(id)) {
            stats.imagesInvalid++;
            stats.warnings.push(`Skipping unsafe image key: ${key}`);
            continue;
        }
        const raw = await redisClient.get(key);
        if (!raw) continue;
        stats.redisImageBytes += Buffer.byteLength(raw, 'utf8');

        const match = raw.match(/^data:([a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
        if (!match) {
            stats.imagesInvalid++;
            stats.warnings.push(`Skipping malformed media data URL in ${key}`);
            continue;
        }
        const mime = match[1].toLowerCase();
        const ext = ALLOWED_BLOB_MIMES.get(mime);
        if (!ext) {
            stats.imagesInvalid++;
            stats.warnings.push(`Skipping unsupported media type "${mime}" in ${key}`);
            continue;
        }

        const binFile = path.join(imagesDir, `${id}.${ext}`);
        const mimeFile = path.join(imagesDir, `${id}.mime`);

        if (!force && await fileExists(binFile)) {
            stats.imagesSkipped++;
            continue;
        }

        const buf = Buffer.from(match[2], 'base64');
        stats.diskImageBytes += buf.length;

        if (!dryRun) {
            await writeAtomic(binFile, buf);
            await writeAtomic(mimeFile, mime, 'utf-8');
            const tsRaw = await redisClient.get(`image_ts:${id}`);
            const ts = tsRaw ? parseInt(tsRaw, 10) : NaN;
            if (Number.isFinite(ts) && ts > 0) {
                const d = new Date(ts);
                await fs.utimes(binFile, d, d).catch(() => {});
            }
        }
        stats.imagesWritten++;
    }

    log(dryRun ? '\n── Dry-run complete (no files written) ──' : '\n── Migration complete ──');
    log(`Target directory : ${outDir}`);
    log(`Users            : ${stats.users}`);
    log(`Settings         : ${stats.settings ? 'yes' : 'no'}`);
    log(`Usage entries    : ${stats.usage}`);
    log(`API example      : ${stats.apiExample ? 'yes' : 'no'}`);
    log(`Boards           : ${stats.boards} (across ${stats.boardOwners} user(s))`);
    log(`Board states     : ${stats.states}`);
    log(`Version histories: ${stats.versions}`);
    log(`Media blobs      : ${stats.imagesWritten} written, ${stats.imagesSkipped} already on disk, ${stats.imagesInvalid} invalid`);
    if (stats.redisImageBytes > 0) {
        log(`Media size       : ${fmtBytes(stats.redisImageBytes)} in Redis (base64) → ${fmtBytes(stats.diskImageBytes)} on disk (binary)`);
    }
    if (stats.skippedFiles > 0) {
        log(`Skipped files    : ${stats.skippedFiles} (pass --force to overwrite)`);
    }
    if (stats.warnings.length > 0) {
        log(`Warnings (${stats.warnings.length}):`);
        for (const w of stats.warnings.slice(0, 20)) log(`  - ${w}`);
        if (stats.warnings.length > 20) log(`  ... and ${stats.warnings.length - 20} more`);
    }

    return stats;
}

async function main() {
    const args = process.argv.slice(2);
    const dryRun = args.includes('--dry-run');
    const force = args.includes('--force');
    const outIdx = args.indexOf('--out');
    const outDir = outIdx >= 0 && args[outIdx + 1]
        ? path.resolve(args[outIdx + 1])
        : DEFAULT_OUT_DIR;

    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) {
        console.error('Error: REDIS_URL environment variable is not set.');
        console.error('Run with: REDIS_URL="redis://..." node scripts/migrate-redis-to-disk.js [--out /app/data] [--dry-run] [--force]');
        process.exit(1);
    }

    console.log(`Connecting to Redis (read-only migration → ${outDir})...`);
    const client = createClient({ url: redisUrl });
    client.on('error', (err) => console.error('Redis error:', err.message));
    await client.connect();

    try {
        await migrateRedisToDisk({ redisClient: client, outDir, dryRun, force });
        if (!dryRun) {
            console.log('\nNext steps on Coolify / Hetzner:');
            console.log('  1. Verify the files in ' + outDir + ' (users.json, boards.json, images/)');
            console.log('  2. Remove REDIS_URL from your app environment variables');
            console.log('  3. Restart / redeploy the app and verify login, boards, and images');
            console.log('  4. Once verified, you can stop or remove the Redis service');
        }
    } finally {
        await client.quit().catch(() => {});
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    main().catch((err) => {
        console.error('Migration failed:', err);
        process.exit(1);
    });
}
