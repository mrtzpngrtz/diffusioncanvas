// Pure-JS GIF89a animated GIF encoder (zero dependencies, browser + Node).
// Uses median-cut 256-color quantization across sampled frames, a fast 5-5-5
// RGB lookup table with 2×2 Bayer ordered dithering, and LZW compression.

const BAYER_2X2 = [
    [-6,  2],
    [ 6, -2]
];

function buildMedianCutPalette(samples, maxColors = 256) {
    if (!samples.length) return new Uint8Array(256 * 3);

    const boxes = [samples];
    while (boxes.length < maxColors) {
        let bestIdx = -1, bestRange = 0, bestChan = 0;
        for (let i = 0; i < boxes.length; i++) {
            const box = boxes[i];
            if (box.length < 2) continue;
            let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
            for (let j = 0; j < box.length; j++) {
                const c = box[j];
                const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
                if (r < rMin) rMin = r; if (r > rMax) rMax = r;
                if (g < gMin) gMin = g; if (g > gMax) gMax = g;
                if (b < bMin) bMin = b; if (b > bMax) bMax = b;
            }
            const rr = rMax - rMin, gr = gMax - gMin, br = bMax - bMin;
            const range = Math.max(rr, gr, br);
            if (range > bestRange) {
                bestRange = range;
                bestIdx = i;
                bestChan = rr >= gr && rr >= br ? 16 : (gr >= br ? 8 : 0);
            }
        }
        if (bestIdx === -1 || bestRange === 0) break;
        const box = boxes.splice(bestIdx, 1)[0];
        const shift = bestChan;
        box.sort((a, b) => ((a >> shift) & 255) - ((b >> shift) & 255));
        const mid = box.length >> 1;
        boxes.push(box.slice(0, mid), box.slice(mid));
    }

    const palette = new Uint8Array(256 * 3);
    for (let i = 0; i < boxes.length && i < 256; i++) {
        const box = boxes[i];
        let rSum = 0, gSum = 0, bSum = 0;
        for (let j = 0; j < box.length; j++) {
            const c = box[j];
            rSum += (c >> 16) & 255;
            gSum += (c >> 8) & 255;
            bSum += c & 255;
        }
        const n = box.length || 1;
        palette[i * 3]     = Math.round(rSum / n);
        palette[i * 3 + 1] = Math.round(gSum / n);
        palette[i * 3 + 2] = Math.round(bSum / n);
    }
    return palette;
}

function buildColorLut(palette, colorCount = 256) {
    const lut = new Uint8Array(32 * 32 * 32);
    for (let r5 = 0; r5 < 32; r5++) {
        const r = (r5 << 3) | (r5 >> 2);
        for (let g5 = 0; g5 < 32; g5++) {
            const g = (g5 << 3) | (g5 >> 2);
            for (let b5 = 0; b5 < 32; b5++) {
                const b = (b5 << 3) | (b5 >> 2);
                let best = 0, bestDist = Infinity;
                for (let i = 0; i < colorCount; i++) {
                    const dr = r - palette[i * 3];
                    const dg = g - palette[i * 3 + 1];
                    const db = b - palette[i * 3 + 2];
                    const d = dr * dr * 2 + dg * dg * 4 + db * db;
                    if (d < bestDist) {
                        bestDist = d;
                        best = i;
                        if (d === 0) break;
                    }
                }
                lut[(r5 << 10) | (g5 << 5) | b5] = best;
            }
        }
    }
    return lut;
}

function mapFrameToIndices(rgba, width, height, lut) {
    const out = new Uint8Array(width * height);
    let p = 0;
    for (let y = 0; y < height; y++) {
        const bRow = BAYER_2X2[y & 1];
        for (let x = 0; x < width; x++) {
            const off = p << 2;
            const d = bRow[x & 1];
            const r = Math.max(0, Math.min(255, rgba[off]     + d));
            const g = Math.max(0, Math.min(255, rgba[off + 1] + d));
            const b = Math.max(0, Math.min(255, rgba[off + 2] + d));
            out[p++] = lut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
        }
    }
    return out;
}

function lzwEncode(indices, minCodeSize = 8) {
    const clearCode = 1 << minCodeSize;
    const eoiCode = clearCode + 1;
    const TABLE_SIZE = 5003;
    const keys = new Int32Array(TABLE_SIZE);
    const vals = new Int16Array(TABLE_SIZE);
    keys.fill(-1);

    const bytes = [];
    let bitBuf = 0;
    let bitCount = 0;
    const writeCode = (code, size) => {
        bitBuf |= code << bitCount;
        bitCount += size;
        while (bitCount >= 8) {
            bytes.push(bitBuf & 255);
            bitBuf >>= 8;
            bitCount -= 8;
        }
    };

    let codeSize = minCodeSize + 1;
    let nextCode = eoiCode + 1;
    let maxCode = 1 << codeSize;

    writeCode(clearCode, codeSize);
    if (!indices.length) {
        writeCode(eoiCode, codeSize);
        if (bitCount > 0) bytes.push(bitBuf & 255);
        return bytes;
    }

    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
        const k = indices[i];
        const key = (prefix << 8) | k;
        let slot = ((key * 2654435761) >>> 0) % TABLE_SIZE;
        let found = -1;
        while (keys[slot] !== -1) {
            if (keys[slot] === key) { found = vals[slot]; break; }
            slot = (slot + 1) % TABLE_SIZE;
        }
        if (found !== -1) {
            prefix = found;
        } else {
            writeCode(prefix, codeSize);
            if (nextCode < 4096) {
                keys[slot] = key;
                vals[slot] = nextCode++;
                if (nextCode > maxCode && codeSize < 12) {
                    codeSize++;
                    maxCode = 1 << codeSize;
                }
            } else {
                writeCode(clearCode, codeSize);
                keys.fill(-1);
                codeSize = minCodeSize + 1;
                nextCode = eoiCode + 1;
                maxCode = 1 << codeSize;
            }
            prefix = k;
        }
    }
    writeCode(prefix, codeSize);
    writeCode(eoiCode, codeSize);
    if (bitCount > 0) bytes.push(bitBuf & 255);
    return bytes;
}

/**
 * Encode RGBA frames into a looping GIF89a Uint8Array.
 * @param {Uint8ClampedArray[]|Uint8Array[]} frames - RGBA pixel buffers (width * height * 4 each)
 * @param {number} width
 * @param {number} height
 * @param {object} [opts]
 * @param {number} [opts.delayCs=6] - Frame delay in centiseconds (1/100s)
 * @param {number} [opts.loop=0] - Loop count (0 = infinite)
 * @returns {Uint8Array}
 */
export function encodeGif(frames, width, height, { delayCs = 6, loop = 0 } = {}) {
    if (!Array.isArray(frames) || frames.length === 0) throw new Error('No frames to encode');
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const delay = Math.max(2, Math.round(delayCs));

    // Sample up to ~24,000 pixels evenly across frames for a shared global palette
    const totalPixels = frames.length * w * h;
    const stride = Math.max(1, Math.floor(totalPixels / 24000));
    const samples = [];
    for (let f = 0; f < frames.length; f++) {
        const rgba = frames[f];
        for (let p = (f * 7) % stride; p < w * h; p += stride) {
            const off = p << 2;
            samples.push((rgba[off] << 16) | (rgba[off + 1] << 8) | rgba[off + 2]);
        }
    }
    const palette = buildMedianCutPalette(samples, 256);
    const lut = buildColorLut(palette, 256);

    const chunks = [];
    const pushBytes = (arr) => chunks.push(arr instanceof Uint8Array ? arr : new Uint8Array(arr));

    // Header + Logical Screen Descriptor + Global Color Table (256 colors)
    pushBytes([
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
        w & 255, (w >> 8) & 255,
        h & 255, (h >> 8) & 255,
        0xF7, 0x00, 0x00
    ]);
    pushBytes(palette);

    // NETSCAPE2.0 Application Extension (looping)
    pushBytes([
        0x21, 0xFF, 0x0B,
        0x4E, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2E, 0x30,
        0x03, 0x01, loop & 255, (loop >> 8) & 255, 0x00
    ]);

    for (const rgba of frames) {
        pushBytes([0x21, 0xF9, 0x04, 0x00, delay & 255, (delay >> 8) & 255, 0x00, 0x00]);
        pushBytes([
            0x2C, 0x00, 0x00, 0x00, 0x00,
            w & 255, (w >> 8) & 255,
            h & 255, (h >> 8) & 255,
            0x00
        ]);
        const indices = mapFrameToIndices(rgba, w, h, lut);
        const lzw = lzwEncode(indices, 8);
        const subBlocks = [8];
        for (let i = 0; i < lzw.length; i += 255) {
            const len = Math.min(255, lzw.length - i);
            subBlocks.push(len);
            for (let j = 0; j < len; j++) subBlocks.push(lzw[i + j]);
        }
        subBlocks.push(0x00);
        pushBytes(subBlocks);
    }

    pushBytes([0x3B]);

    const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) { out.set(c, offset); offset += c.length; }
    return out;
}
