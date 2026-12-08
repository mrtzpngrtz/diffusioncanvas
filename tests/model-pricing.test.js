import test from 'node:test';
import assert from 'node:assert/strict';
import {
    formatPrice,
    formatCredits,
    getModelBadge,
    getPromptOptionLabel,
    getFormatOptionLabel,
    updateModelPricing,
    DEFAULT_MODEL_PRICES,
    DEFAULT_MODEL_COSTS
} from '../modules/ModelPricing.js';

test('formatPrice formats various dollar amounts correctly', () => {
    assert.equal(formatPrice(undefined), '');
    assert.equal(formatPrice(null), '');
    assert.equal(formatPrice(0), '$0');
    assert.equal(formatPrice(0.06), '$0.06');
    assert.equal(formatPrice(0.02), '$0.02');
    assert.equal(formatPrice(0.015), '$0.015');
    assert.equal(formatPrice(0.101), '~$0.10');
    assert.equal(formatPrice(0.134), '~$0.13');
    assert.equal(formatPrice(0.039), '~$0.04');
    assert.equal(formatPrice(0.053), '~$0.05');
    assert.equal(formatPrice(1.09), '$1.09');
    assert.equal(formatPrice(0.10, '/s'), '$0.10/s');
});

test('formatCredits handles singular and plural credits', () => {
    assert.equal(formatCredits(undefined), '');
    assert.equal(formatCredits(null), '');
    assert.equal(formatCredits(1), '1 Credit');
    assert.equal(formatCredits(4), '4 Credits');
    assert.equal(formatCredits(0), '0 Credits');
});

test('getModelBadge returns combined USD price and credits', () => {
    assert.equal(getModelBadge('gemini-nano-banana-3'), '~$0.05 · 3 Credits');
    assert.equal(getModelBadge('gemini-3.1-flash-image'), '~$0.10 · 4 Credits');
    assert.equal(getModelBadge('imagen-4.0-ultra-generate-001'), '$0.06 · 3 Credits');
    assert.equal(getModelBadge('flux-2-klein-9b-preview'), '$0.015 · 3 Credits');
    assert.equal(getModelBadge('bytedance/seedance-2.0', { unit: '/s' }), '$0.10/s · 8 Credits');
});

test('getPromptOptionLabel includes model name, capability, price, and credits', () => {
    const labelNB3 = getPromptOptionLabel('gemini-nano-banana-3');
    assert.equal(labelNB3, 'Nano Banana 3 (image edit · ~$0.05 · 3 Credits)');

    const labelFlash = getPromptOptionLabel('gemini-3.1-flash-image');
    assert.equal(labelFlash, 'Nano Banana Flash (image edit · ~$0.10 · 4 Credits)');

    const labelImagen = getPromptOptionLabel('imagen-4.0-ultra-generate-001');
    assert.equal(labelImagen, 'Imagen Ultra (text to image · $0.06 · 3 Credits)');

    const labelFlux = getPromptOptionLabel('flux-2-pro-preview');
    assert.equal(labelFlux, 'FLUX.2 Pro (text & edit · $0.03 · 5 Credits)');
});

test('getFormatOptionLabel includes model name, price, and credits', () => {
    assert.equal(getFormatOptionLabel('gemini-nano-banana-3', 'Nano Banana 3'), 'Nano Banana 3 (~$0.05 · 3 Credits)');
    const label = getFormatOptionLabel('gemini-3.1-flash-image', 'Nano Banana Flash');
    assert.equal(label, 'Nano Banana Flash (~$0.10 · 4 Credits)');
});

test('updateModelPricing updates prices dynamically', () => {
    updateModelPricing({ 'gemini-3.1-flash-image': 10 }, { 'gemini-3.1-flash-image': 0.25 });
    assert.equal(getModelBadge('gemini-3.1-flash-image'), '$0.25 · 10 Credits');
    assert.equal(getPromptOptionLabel('gemini-3.1-flash-image'), 'Nano Banana Flash (image edit · $0.25 · 10 Credits)');

    // Reset back to defaults
    updateModelPricing(DEFAULT_MODEL_COSTS, DEFAULT_MODEL_PRICES);
    assert.equal(getModelBadge('gemini-3.1-flash-image'), '~$0.10 · 4 Credits');
});

test('refreshAllModelSelects updates DOM elements when present', () => {
    const dummyOptions = [
        { value: 'gemini-3.1-flash-image', textContent: 'old label' },
        { value: 'unknown-model', textContent: 'stay same' }
    ];
    const dummySelect = {
        querySelectorAll: () => dummyOptions
    };
    globalThis.document = {
        querySelectorAll: (selector) => {
            if (selector.includes('.prompt-node')) return [dummySelect];
            return [];
        }
    };
    try {
        updateModelPricing({ 'gemini-3.1-flash-image': 5 }, { 'gemini-3.1-flash-image': 0.12 });
        assert.equal(dummyOptions[0].textContent, 'Nano Banana Flash (image edit · $0.12 · 5 Credits)');
        assert.equal(dummyOptions[1].textContent, 'stay same');
    } finally {
        delete globalThis.document;
        updateModelPricing(DEFAULT_MODEL_COSTS, DEFAULT_MODEL_PRICES);
    }
});

