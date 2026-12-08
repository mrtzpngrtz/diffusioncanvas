import { NodeBase } from './NodeBase.js';
import { getModelBadge } from '../modules/ModelPricing.js';

export const NB3_MODES = [
    { id: 'alpha',     label: 'Alpha / Cutout' },
    { id: 'decompose', label: 'Decompose Layers' },
    { id: 'mask',      label: 'Hard Mask Edit' },
    { id: 'upscale',   label: 'Direct Upscale' },
    { id: 'svg',       label: 'Layered SVG' }
];

export function buildDecomposePrompt(layerCount = 4) {
    const n = Math.min(6, Math.max(3, Math.round(Number(layerCount) || 4)));
    return `Decompose this image into ${n} separate full-canvas registered layers, keeping every element at its EXACT original pixel coordinates and scale (do not re-center, enlarge, or crop any layer): (1) the clean, fully inpainted background with all foreground subjects removed, and (2) through (${n}) each distinct midground/foreground subject or graphic element isolated on a transparent background in back-to-front depth order.`;
}

const MODE_PLACEHOLDERS = {
    alpha: 'Describe a transparent RGBA asset, or connect an image to cut out / edit with alpha…',
    decompose: 'Describe how to split the connected image into registered transparent layers…',
    mask: 'Describe what should replace the white/painted masked region…',
    upscale: '',
    svg: 'Describe a clean poster, logo, icon, or illustration to generate as a layered editable SVG…'
};

const RATIOS = [
    ['original', 'Original — keep source ratio'],
    ['1:1', '1:1 — square'], ['2:3', '2:3 — portrait'], ['3:2', '3:2 — landscape'],
    ['3:4', '3:4 — portrait'], ['4:3', '4:3 — landscape'], ['4:5', '4:5 — portrait'],
    ['5:4', '5:4 — landscape'], ['9:16', '9:16 — tall'], ['16:9', '16:9 — wide'], ['21:9', '21:9 — ultrawide']
];

export class NanoBanana3Node extends NodeBase {
    create(nodeId, x, y, callbacks) {
        const nodeEl = document.createElement('div');
        nodeEl.className = 'node prompt-node nanobanana3-node';
        nodeEl.id = nodeId;
        nodeEl.style.left = `${x}px`;
        nodeEl.style.top = `${y}px`;
        nodeEl.style.width = '340px';

        const badge = getModelBadge('gemini-nano-banana-3');
        nodeEl.innerHTML = this._buildHTML(nodeId, badge);

        const node = {
            id: nodeId,
            type: 'nanobanana3',
            element: nodeEl,
            data: {
                model: 'gemini-nano-banana-3',
                nb3Mode: 'alpha',
                nb3Background: 'transparent',
                nb3Layers: 4,
                nb3Thinking: 'medium',
                nb3StackTarget: 'layer3d',
                prompt: '',
                promptEdited: false,
                aspectRatio: 'original',
                resolution: 'hd',
                outputFormat: 'png',
                connectedImages: [],
                connectedPrompts: []
            },
            position: { x, y }
        };

        const modeSel      = nodeEl.querySelector('.nb3-mode-select');
        const hintEl       = nodeEl.querySelector('.nb3-hint');
        const promptWrap   = nodeEl.querySelector('.nb3-prompt-wrap');
        const textarea     = nodeEl.querySelector('.nb3-prompt');
        const charCount    = nodeEl.querySelector('.prompt-char-count');
        const resetBtn     = nodeEl.querySelector('.nb3-reset-btn');
        const ratioRow     = nodeEl.querySelector('.nb3-ratio-row');
        const ratioSel     = nodeEl.querySelector('.nb3-ratio-select');
        const restoreBtn   = nodeEl.querySelector('.aspect-restore-btn');
        const resSel       = nodeEl.querySelector('.nb3-resolution-select');
        const fmtSel       = nodeEl.querySelector('.nb3-format-select');
        const optsRow      = nodeEl.querySelector('.nb3-opts-row');
        const thinkingSel  = nodeEl.querySelector('.nb3-thinking-select');
        const bgSel        = nodeEl.querySelector('.nb3-bg-select');
        const layersSel    = nodeEl.querySelector('.nb3-layers-select');
        const wireCompWrap = nodeEl.querySelector('.nb3-wire-comp');
        const stackSel     = nodeEl.querySelector('.nb3-stack-select');

        const updateCounter = (text) => {
            const words = text.trim() === '' ? 0 : text.trim().split(/\s+/).length;
            charCount.textContent = `${text.length} chars · ${words} words`;
        };

        const updateHint = () => {
            const mode = node.data.nb3Mode;
            const imgs = node.data.connectedImages || [];
            const first = imgs[0];
            if (mode === 'alpha') {
                hintEl.textContent = imgs.length
                    ? `${imgs.length} source image${imgs.length > 1 ? 's' : ''} connected · RGBA alpha preserved`
                    : 'Text-to-RGBA PNG or connect image(s) for cutouts & alpha edits';
            } else if (mode === 'decompose') {
                hintEl.textContent = imgs.length
                    ? `Splits connected image into ${node.data.nb3Layers} registered transparent PNG layers`
                    : 'Connect a source image to split into transparent layers';
            } else if (mode === 'mask') {
                if (!imgs.length) hintEl.textContent = 'Connect a base image, then paint a mask with Draw (or connect a 2nd mask image)';
                else if (first?.data?.maskData) hintEl.textContent = 'Using painted Draw overlay on connected image as binary hard mask';
                else if (imgs.length >= 2) hintEl.textContent = 'Input 1 = base image · Input 2 = binary mask (white = edit, black = keep)';
                else hintEl.textContent = 'Paint a mask on the connected image (pencil icon) or connect a 2nd mask image';
            } else if (mode === 'upscale') {
                hintEl.textContent = imgs.length
                    ? 'Direct prompt-free upsampling preserving exact composition & aspect ratio'
                    : 'Connect a source image to upscale to 2K, 4K, or 8K';
            } else {
                hintEl.textContent = 'Outputs a flattened PNG preview + downloadable layered .svg with live text & groups';
            }
        };

        const syncModeUI = ({ resetDecomposePrompt = false } = {}) => {
            const mode = node.data.nb3Mode || 'alpha';
            const isUpscale = mode === 'upscale';
            const isAlpha = mode === 'alpha';
            const isDecompose = mode === 'decompose';
            const isMask = mode === 'mask';
            const isSvg = mode === 'svg';

            promptWrap.style.display = isUpscale ? 'none' : '';
            ratioRow.style.display = isUpscale ? 'none' : '';
            resetBtn.style.display = isDecompose ? '' : 'none';
            bgSel.style.display = isAlpha ? '' : 'none';
            layersSel.style.display = isDecompose ? '' : 'none';
            wireCompWrap.style.display = isDecompose ? '' : 'none';
            optsRow.style.display = isUpscale ? 'none' : '';
            optsRow.style.gridTemplateColumns = (isAlpha || isDecompose) ? '1fr 1fr' : '1fr';
            textarea.placeholder = MODE_PLACEHOLDERS[mode] || '';

            const opt1k = resSel.querySelector('option[value="standard"]');
            if (opt1k) { opt1k.disabled = isUpscale; opt1k.hidden = isUpscale; }
            if (isUpscale && node.data.resolution === 'standard') {
                node.data.resolution = '4k';
                resSel.value = '4k';
            }

            const pngOnly = (isAlpha && node.data.nb3Background === 'transparent') || isDecompose || isMask || isSvg;
            const optJpg = fmtSel.querySelector('option[value="jpg"]');
            if (optJpg) { optJpg.disabled = pngOnly; optJpg.hidden = pngOnly; }
            if (pngOnly && node.data.outputFormat !== 'png') {
                node.data.outputFormat = 'png';
                fmtSel.value = 'png';
            }

            if (isDecompose && (resetDecomposePrompt || (!node.data.promptEdited && !node.data.prompt.trim()))) {
                node.data.prompt = buildDecomposePrompt(node.data.nb3Layers);
                node.data.promptEdited = false;
                textarea.value = node.data.prompt;
                updateCounter(node.data.prompt);
            }

            restoreBtn.style.display = node.data.aspectRatio === 'original' ? 'none' : '';
            updateHint();
            callbacks.updateGenerateButton(node);
        };

        modeSel.addEventListener('change', (e) => {
            const prev = node.data.nb3Mode;
            node.data.nb3Mode = e.target.value;
            if (node.data.nb3Mode === 'upscale' && node.data.resolution === 'hd') {
                node.data.resolution = '4k';
                resSel.value = '4k';
            }
            if (node.data.nb3Mode === 'decompose' && prev !== 'decompose') {
                node.data.nb3Thinking = 'high';
                thinkingSel.value = 'high';
            }
            if (prev === 'decompose' && node.data.nb3Mode !== 'decompose' && !node.data.promptEdited) {
                node.data.prompt = '';
                textarea.value = '';
                updateCounter('');
            }
            syncModeUI({ resetDecomposePrompt: node.data.nb3Mode === 'decompose' && !node.data.promptEdited });
        });

        textarea.addEventListener('input', (e) => {
            node.data.prompt = e.target.value;
            node.data.promptEdited = e.target.value.trim().length > 0;
            updateCounter(e.target.value);
            callbacks.updateGenerateButton(node);
        });

        resetBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            node.data.promptEdited = false;
            syncModeUI({ resetDecomposePrompt: true });
        });

        ratioSel.addEventListener('change', (e) => {
            node.data.aspectRatio = e.target.value;
            restoreBtn.style.display = node.data.aspectRatio === 'original' ? 'none' : '';
        });

        restoreBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            node.data.aspectRatio = 'original';
            ratioSel.value = 'original';
            restoreBtn.style.display = 'none';
        });

        resSel.addEventListener('change', (e) => { node.data.resolution = e.target.value; callbacks.updateGenerateButton(node); });
        fmtSel.addEventListener('change', (e) => { node.data.outputFormat = e.target.value; });
        thinkingSel.addEventListener('change', (e) => { node.data.nb3Thinking = e.target.value; });
        bgSel.addEventListener('change', (e) => { node.data.nb3Background = e.target.value; syncModeUI(); });
        layersSel.addEventListener('change', (e) => {
            node.data.nb3Layers = parseInt(e.target.value, 10) || 4;
            syncModeUI({ resetDecomposePrompt: !node.data.promptEdited });
        });
        stackSel.addEventListener('change', (e) => { node.data.nb3StackTarget = e.target.value; });
        wireCompWrap.addEventListener('pointerdown', (e) => e.stopPropagation());
        nodeEl.querySelector('.prompt-clone-btn').addEventListener('click', (e) => { e.stopPropagation(); callbacks.cloneNode(node.id); });

        node.updateModeLabel = () => { updateHint(); callbacks.updateGenerateButton(node); };

        node.syncSettingsUI = () => {
            node.data.model = 'gemini-nano-banana-3';
            if (!NB3_MODES.some(m => m.id === node.data.nb3Mode)) node.data.nb3Mode = 'alpha';
            modeSel.value = node.data.nb3Mode;
            textarea.value = node.data.prompt || '';
            updateCounter(textarea.value);
            ratioSel.value = node.data.aspectRatio || 'original';
            resSel.value = node.data.resolution || 'hd';
            fmtSel.value = node.data.outputFormat || 'png';
            thinkingSel.value = node.data.nb3Thinking || 'medium';
            bgSel.value = node.data.nb3Background || 'transparent';
            layersSel.value = String(node.data.nb3Layers || 4);
            if (!['layer3d', 'comp', 'none'].includes(node.data.nb3StackTarget)) {
                node.data.nb3StackTarget = node.data.nb3WireComp === false ? 'none' : 'layer3d';
            }
            stackSel.value = node.data.nb3StackTarget;
            syncModeUI();
        };

        syncModeUI();

        nodeEl.querySelector('.generate-btn').addEventListener('click', () => callbacks.generateImage(node));
        nodeEl.querySelector('.node-close').addEventListener('click', () => callbacks.removeNode(nodeId));
        nodeEl.querySelectorAll('.connection-point').forEach(point => {
            this.setupConnectionPoint(point, nodeId, callbacks.startConnection);
        });

        const resizeHandle = document.createElement('div');
        resizeHandle.className = 'resize-handle';
        nodeEl.appendChild(resizeHandle);
        this.setupNodeResize(nodeEl, node, resizeHandle, callbacks.startResize);
        this.setupNodeDragging(nodeEl, node, callbacks.startDrag);
        return node;
    }

    _buildHTML(nodeId, badge) {
        return `
            ${this.createNodeHeader('Nano Banana 3', 'i-sparkle')}
            <div class="node-content">
                <select class="model-select nb3-mode-select" title="Nano Banana 3 mode">
                    ${NB3_MODES.map(m => `<option value="${m.id}">${m.label}</option>`).join('')}
                </select>
                <div class="nb3-hint"></div>
                <div class="nb3-prompt-wrap">
                    <div class="prompt-meta">
                        <span class="prompt-char-count">0 chars · 0 words</span>
                        <button class="icon-btn nb3-reset-btn" title="Reset decompose prompt" style="display:none"><svg class="icon"><use href="#i-refresh"/></svg></button>
                        <button class="icon-btn node-clone prompt-clone-btn" title="Clone Node"><svg class="icon"><use href="#i-copy"/></svg></button>
                    </div>
                    <textarea class="nb3-prompt" placeholder="${MODE_PLACEHOLDERS.alpha}" spellcheck="false"></textarea>
                </div>
                <div class="aspect-ratio-row nb3-ratio-row">
                    <select class="aspect-ratio-select nb3-ratio-select">
                        ${RATIOS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}
                    </select>
                    <button class="aspect-restore-btn" title="Restore original ratio" style="display:none"><svg class="icon"><use href="#i-refresh"/></svg></button>
                </div>
                <div class="prompt-row-2col">
                    <select class="resolution-select nb3-resolution-select" title="Output resolution">
                        <option value="standard">1K</option>
                        <option value="hd" selected>2K (HD)</option>
                        <option value="4k">4K</option>
                        <option value="8k">8K</option>
                    </select>
                    <select class="output-format-select nb3-format-select" title="Output format">
                        <option value="png" selected>PNG</option>
                        <option value="jpg">JPG</option>
                    </select>
                </div>
                <div class="prompt-row-2col nb3-opts-row">
                    <select class="resolution-select nb3-thinking-select" title="Thinking depth">
                        <option value="minimal">Think: Min</option>
                        <option value="medium" selected>Think: Med</option>
                        <option value="high">Think: High</option>
                    </select>
                    <select class="output-format-select nb3-bg-select" title="Background">
                        <option value="transparent" selected>BG: Transparent</option>
                        <option value="auto">BG: Auto</option>
                        <option value="opaque">BG: Opaque</option>
                    </select>
                    <select class="output-format-select nb3-layers-select" title="Layers" style="display:none">
                        <option value="3">3 layers</option><option value="4" selected>4 layers</option>
                        <option value="5">5 layers</option><option value="6">6 layers</option>
                    </select>
                </div>
                <div class="prompt-row-2col nb3-wire-comp" style="display:none">
                    <span class="nb3-stack-label">Stack layers</span>
                    <select class="output-format-select nb3-stack-select" title="Automatically wire decomposed layers into a node">
                        <option value="layer3d" selected>3D Layers</option>
                        <option value="comp">Composite</option>
                        <option value="none">Result nodes only</option>
                    </select>
                </div>
            </div>
            ${this.createConnectionPoints(nodeId, true, true)}
            <div class="node-actions">
                <div class="model-indicator nb3-model-indicator">${badge ? `Nano Banana 3 · ${badge}` : 'Nano Banana 3'}</div>
                <button class="node-btn generate-btn" disabled>Generate RGBA</button>
            </div>
        `;
    }
}
