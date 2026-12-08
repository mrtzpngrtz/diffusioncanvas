import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeGif } from '../modules/GifEncoder.js';

function makeGradientFrame(w, h, shift) {
    const buf = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const off = (y * w + x) * 4;
            buf[off]     = (x * 4 + shift) & 255;
            buf[off + 1] = (y * 4 + shift * 2) & 255;
            buf[off + 2] = ((x + y) * 3) & 255;
            buf[off + 3] = 255;
        }
    }
    return buf;
}

test('encodeGif produces valid looping GIF89a with expected dimensions, frames, and trailer', () => {
    const w = 64, h = 40;
    const frames = [0, 20, 40, 60].map(s => makeGradientFrame(w, h, s));
    const gif = encodeGif(frames, w, h, { delayCs: 7, loop: 0 });

    assert.ok(gif instanceof Uint8Array);
    // GIF89a magic
    assert.equal(Buffer.from(gif.slice(0, 6)).toString('ascii'), 'GIF89a');
    // Dimensions (little-endian)
    assert.equal(gif[6] | (gif[7] << 8), w);
    assert.equal(gif[8] | (gif[9] << 8), h);
    // NETSCAPE2.0 extension present
    assert.ok(Buffer.from(gif).includes(Buffer.from('NETSCAPE2.0')));
    // Trailer byte 0x3B at end
    assert.equal(gif[gif.length - 1], 0x3B);

    // Count Graphic Control Extension blocks (0x21 0xF9 0x04) — should match frame count
    let gceCount = 0;
    for (let i = 0; i < gif.length - 6; i++) {
        if (gif[i] === 0x21 && gif[i + 1] === 0xF9 && gif[i + 2] === 0x04) {
            assert.equal(gif[i + 4] | (gif[i + 5] << 8), 7);
            gceCount++;
        }
    }
    assert.equal(gceCount, frames.length);
});

test('encodeGif handles large frames requiring LZW table reset (>4096 codes)', () => {
    const w = 160, h = 120;
    // High-entropy noise guarantees LZW clear-code resets
    const frame = new Uint8ClampedArray(w * h * 4);
    let seed = 1337;
    for (let i = 0; i < frame.length; i += 4) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        frame[i] = seed & 255;
        frame[i + 1] = (seed >> 8) & 255;
        frame[i + 2] = (seed >> 16) & 255;
        frame[i + 3] = 255;
    }
    const gif = encodeGif([frame, frame], w, h, { delayCs: 5 });
    assert.equal(Buffer.from(gif.slice(0, 6)).toString('ascii'), 'GIF89a');
    assert.equal(gif[gif.length - 1], 0x3B);
    assert.ok(gif.length > 1000);
});

test('encodeGif throws on empty frames', () => {
    assert.throws(() => encodeGif([], 32, 32), /No frames/);
});
