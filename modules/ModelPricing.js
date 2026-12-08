export const DEFAULT_MODEL_PRICES = {
    'gemini-nano-banana-3': 0.0504,
    'gemini-3.1-flash-image': 0.101,
    'gemini-3-pro-image': 0.134,
    'gemini-2.5-flash-image': 0.039,
    'imagen-4.0-ultra-generate-001': 0.06,
    'imagen-4.0-fast-generate-001': 0.02,
    'gpt-image-2.6-sunburst': 0.053,
    'gpt-image-2.6-flare': 0.053,
    'gpt-image-2.5-sunburst': 0.053,
    'gpt-image-2.5-flare': 0.053,
    'gpt-image-2-2026-04-21': 0.053,
    'gpt-image-1.5': 0.034,
    'flux-2-max': 0.07,
    'flux-2-pro-preview': 0.03,
    'flux-2-pro': 0.03,
    'flux-2-flex': 0.05,
    'flux-2-klein-9b-preview': 0.015,
    'flux-2-klein-9b': 0.015,
    'bytedance/seedance-2.0': 0.10,
    'bytedance/seedance-2.0-fast': 0.05,
    'bytedance/seedance-2.5': 0.10,
    'gemini-omni-1.1-flash': 0.10,
    'fishwowater/trellis2': 1.09,
    'tencent/hunyuan-3d-3.1': 0.40,
    'prunaai/hunyuan3d-2': 0.20,
    'firtoz/trellis': 0.10,
    'hyper3d/rodin': 0.50,
    'anthropic/claude-sonnet-5': 0.011,
    'anthropic/claude-opus-5': 0.028,
    'google/gemini-3.7-flash': 0.004
};

export const DEFAULT_MODEL_COSTS = {
    'gemini-nano-banana-3': 3,
    'gemini-3.1-flash-image': 4,
    'gemini-3-pro-image': 6,
    'gemini-2.5-flash-image': 2,
    'imagen-4.0-ultra-generate-001': 3,
    'imagen-4.0-fast-generate-001': 2,
    'gpt-image-2.6-sunburst': 4,
    'gpt-image-2.6-flare': 3,
    'gpt-image-2.5-sunburst': 4,
    'gpt-image-2.5-flare': 3,
    'gpt-image-2-2026-04-21': 3,
    'gpt-image-1.5': 3,
    'flux-2-max': 6,
    'flux-2-pro-preview': 5,
    'flux-2-pro': 5,
    'flux-2-flex': 4,
    'flux-2-klein-9b-preview': 3,
    'flux-2-klein-9b': 3,
    'bytedance/seedance-2.0': 8,
    'bytedance/seedance-2.0-fast': 4,
    'bytedance/seedance-2.5': 8,
    'gemini-omni-1.1-flash': 6,
    'fishwowater/trellis2': 6,
    'tencent/hunyuan-3d-3.1': 8,
    'prunaai/hunyuan3d-2': 3,
    'firtoz/trellis': 3,
    'hyper3d/rodin': 10,
    'anthropic/claude-sonnet-5': 1,
    'anthropic/claude-opus-5': 2,
    'google/gemini-3.7-flash': 1
};


export const currentPrices = { ...DEFAULT_MODEL_PRICES };
export const currentCosts = { ...DEFAULT_MODEL_COSTS };

export function formatPrice(usd, unit = '') {
    if (usd === undefined || usd === null) return '';
    if (usd === 0) return '$0' + unit;
    const s = String(usd);
    let priceStr;
    if (usd < 0.01 || (usd < 0.1 && s.length <= 5 && s.endsWith('5'))) {
        priceStr = `$${usd}`;
    } else {
        const rounded2 = Math.round(usd * 100) / 100;
        const isApprox = Math.abs(usd - rounded2) > 0.0001;
        priceStr = `${isApprox ? '~' : ''}$${rounded2.toFixed(2)}`;
    }
    return priceStr + unit;
}

export function formatCredits(credits) {
    if (credits === undefined || credits === null) return '';
    return `${credits} Credit${credits === 1 ? '' : 's'}`;
}

export function getModelBadge(modelId, { unit = '' } = {}) {
    const usd = currentPrices[modelId] ?? DEFAULT_MODEL_PRICES[modelId];
    const credits = currentCosts[modelId] ?? DEFAULT_MODEL_COSTS[modelId];
    const pStr = formatPrice(usd, unit);
    const cStr = formatCredits(credits);
    if (pStr && cStr) return `${pStr} · ${cStr}`;
    return pStr || cStr || '';
}

export const PROMPT_IMAGE_MODELS = [
    { id: 'gemini-nano-banana-3', name: 'Nano Banana 3', capability: 'image edit' },
    { id: 'gemini-3.1-flash-image', name: 'Nano Banana Flash', capability: 'image edit' },
    { id: 'gemini-3-pro-image', name: 'Nano Banana Pro', capability: 'image edit' },
    { id: 'gemini-2.5-flash-image', name: 'Nano Banana', capability: 'image edit' },
    { id: 'imagen-4.0-ultra-generate-001', name: 'Imagen Ultra', capability: 'text to image' },
    { id: 'imagen-4.0-fast-generate-001', name: 'Imagen Fast', capability: 'text to image' },
    { id: 'gpt-image-2.6-sunburst', name: 'GPT Image 2.6 Sunburst', capability: 'text & edit' },
    { id: 'gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare', capability: 'text & edit' },
    { id: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst', capability: 'text & edit' },
    { id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', capability: 'text & edit' },
    { id: 'gpt-image-2-2026-04-21', name: 'GPT Image 2', capability: 'text & edit' },
    { id: 'gpt-image-1.5', name: 'GPT Image 1.5', capability: 'text & edit' },
    { id: 'flux-2-pro-preview', name: 'FLUX.2 Pro', capability: 'text & edit' },
    { id: 'flux-2-pro', name: 'FLUX.2 Pro · fixed', capability: 'text & edit' },
    { id: 'flux-2-flex', name: 'FLUX.2 Flex', capability: 'text & edit' },
    { id: 'flux-2-klein-9b-preview', name: 'FLUX.2 Klein', capability: 'text & edit' },
    { id: 'flux-2-klein-9b', name: 'FLUX.2 Klein · fixed', capability: 'text & edit' },
    { id: 'flux-2-max', name: 'FLUX.2 Max', capability: 'text & edit' }
];

export function getPromptOptionLabel(modelId) {
    const item = PROMPT_IMAGE_MODELS.find(m => m.id === modelId);
    if (!item) return null;
    const badge = getModelBadge(modelId);
    return `${item.name} (${item.capability}${badge ? ` · ${badge}` : ''})`;
}

export function getFormatOptionLabel(modelId, baseName) {
    const badge = getModelBadge(modelId);
    return badge ? `${baseName} (${badge})` : baseName;
}

export function updateModelPricing(costs, prices) {
    if (costs && typeof costs === 'object') Object.assign(currentCosts, costs);
    if (prices && typeof prices === 'object') Object.assign(currentPrices, prices);
    refreshAllModelSelects();
}

export function refreshAllModelSelects() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('.prompt-node:not(.video-node):not(.chat-node):not(.format-node):not(.outpaint-node):not(.nanobanana3-node) select.model-select').forEach(sel => {
        sel.querySelectorAll('option').forEach(opt => {
            const newLabel = getPromptOptionLabel(opt.value);
            if (newLabel) opt.textContent = newLabel;
        });
    });

    document.querySelectorAll('select.format-model-select, select.outpaint-model-select').forEach(sel => {
        sel.querySelectorAll('option').forEach(opt => {
            const baseName = opt.textContent.replace(/\s*\([^)]*\)\s*$/, '').trim();
            if (baseName) opt.textContent = getFormatOptionLabel(opt.value, baseName);
        });
    });

    document.querySelectorAll('select.video-model-select').forEach(sel => {
        sel.querySelectorAll('option').forEach(opt => {
            const baseName = opt.textContent.replace(/\s*\([^)]*\)\s*$/, '').trim();
            if (baseName) {
                const badge = getModelBadge(opt.value, { unit: '/s' });
                opt.textContent = badge ? `${baseName} (${badge})` : baseName;
            }
        });
    });

    document.querySelectorAll('select.to3d-model-select, select.chat-model-select').forEach(sel => {
        sel.querySelectorAll('option').forEach(opt => {
            const baseName = opt.textContent.replace(/\s*\([^)]*\)\s*$/, '').trim();
            if (baseName) {
                const badge = getModelBadge(opt.value);
                opt.textContent = badge ? `${baseName} (${badge})` : baseName;
            }
        });
    });

    document.querySelectorAll('.nb3-model-indicator').forEach(el => {
        const badge = getModelBadge('gemini-nano-banana-3');
        el.textContent = badge ? `Nano Banana 3 · ${badge}` : 'Nano Banana 3';
    });
}
