import { ImageNode } from '../nodes/ImageNode.js';
import { PromptNode, imageModelLabel } from '../nodes/PromptNode.js';
import { ActionNode } from '../nodes/ActionNode.js';
import { DrawNode } from '../nodes/DrawNode.js';
import { ResultNode } from '../nodes/ResultNode.js';
import { bindPromptOverlayToggle } from '../nodes/NodeBase.js';
import { createDrawSurface, drawToolbarHTML } from './DrawTools.js';

// Resize floors — low enough to shrink a node to a thumbnail, high enough that
// the header stays readable and the resize handle stays reachable.
const MIN_NODE_WIDTH = 160;
const MIN_NODE_HEIGHT = 90;
import { ThreeDNode } from '../nodes/ThreeDNode.js';
import { VideoNode, VIDEO_MODELS } from '../nodes/VideoNode.js';
import { VideoResultNode } from '../nodes/VideoResultNode.js';
import { FormatNode } from '../nodes/FormatNode.js';
import { ImageTo3DNode, IMAGE_TO_3D_MODELS } from '../nodes/ImageTo3DNode.js';
import { CompNode } from '../nodes/CompNode.js';
import { OutpaintNode } from '../nodes/OutpaintNode.js';
import { ChatNode, CHAT_MODELS } from '../nodes/ChatNode.js';
import { CompareNode } from '../nodes/CompareNode.js';
import { NanoBanana3Node } from '../nodes/NanoBanana3Node.js';
import { Layer3DNode } from '../nodes/Layer3DNode.js';

export class NodeManager {
    constructor(canvasManager, connectionManager, uiManager, apiManager) {
        this.canvasManager = canvasManager;
        this.connectionManager = connectionManager;
        this.uiManager = uiManager;
        this.apiManager = apiManager; // To pass to nodes for generation

        this.nodes = [];
        this.nodeIdCounter = 0;
        this.nodeCanvas = document.getElementById('nodeCanvas');

        // Dragging state
        this.isDragging = false;
        this.draggedNode = null;
        this.dragOffset = { x: 0, y: 0 };
        this.multiDragOffsets = new Map(); // nodeId -> {x, y}

        // Resizing state
        this.isResizing = false;
        this.resizedNode = null;
        this.resizeStart = { x: 0, y: 0, width: 0, height: 0, imageWidth: 0 };

        // Multi-select state
        this.selectedNodes = new Set(); // set of node IDs
        this.isMarquee = false;
        this.marqueeStart = { x: 0, y: 0 };
        this.marqueeEl = null;
    }

    init() {
        this.setupGlobalEvents();
        this.setupMarquee();
    }

    setupGlobalEvents() {
        document.addEventListener('pointermove', (e) => this.handleMouseMove(e));
        document.addEventListener('pointerup', (e) => this.handleMouseUp(e));
    }

    createNode(type, x, y, data = null, id = null) {
        let node;
        const nodeId = id || `node-${this.nodeIdCounter++}`;
        // If id was provided, we don't increment counter, or we ensure counter is higher?
        // To avoid collisions, maybe we should update counter if we see a high number.
        // But simpler is just to let counter grow or assume loaded IDs are distinct from new ones.
        // The loader sets counter to max from saved state, so new IDs start higher.
        
        // Callbacks passed to nodes
        const callbacks = {
            removeNode: (id) => this.removeNode(id),
            startConnection: (e, id, el) => this.connectionManager.startConnection(e, id, el),
            startDrag: (e, n) => this.startDrag(e, n),
            startResize: (e, n) => this.startResize(e, n),
            cloneNode: (id) => this.cloneNode(id),
            handleImageFile: (file, n) => this.handleImageFile(file, n),
            updateGenerateButton: (n) => this.updateGenerateButton(n),
            generateImage: (n) => this.handleGenerateImage(n),
            openLightbox: (src, node) => this.uiManager.openLightbox(src, node),
            downloadImage: (src, name, meta) => this.downloadImage(src, name, meta),
            updateDrawNodeImage: (n) => this.updateDrawNodeImage(n),
            setupDraw: (n, w) => this._setupDrawOverlay(n, w),
            promptFromChat: (n, text) => this.createPromptFromChat(n, text)
        };

        switch (type) {
            case 'image':
                node = new ImageNode().create(nodeId, x, y, callbacks);
                break;
            case 'prompt':
                node = new PromptNode().create(nodeId, x, y, callbacks);
                break;
            case 'action':
                node = new ActionNode().create(nodeId, x, y, callbacks);
                break;
            case 'draw':
                node = new DrawNode().create(nodeId, x, y, callbacks);
                break;
            case 'threed':
                node = new ThreeDNode().create(nodeId, x, y, callbacks);
                break;
            case 'video':
                node = new VideoNode().create(nodeId, x, y, callbacks);
                break;
            case 'format':
                node = new FormatNode().create(nodeId, x, y, callbacks);
                break;
            case 'imageto3d':
                node = new ImageTo3DNode().create(nodeId, x, y, callbacks);
                break;
            case 'comp':
                node = new CompNode().create(nodeId, x, y, callbacks);
                break;
            case 'layer3d':
                node = new Layer3DNode().create(nodeId, x, y, callbacks);
                break;
            case 'outpaint':
                node = new OutpaintNode().create(nodeId, x, y, callbacks);
                break;
            case 'chat':
                node = new ChatNode().create(nodeId, x, y, callbacks);
                break;
            case 'compare':
                node = new CompareNode().create(nodeId, x, y, callbacks);
                break;
            case 'nanobanana3':
                node = new NanoBanana3Node().create(nodeId, x, y, callbacks);
                break;
            case 'videoresult': {
                const vidData = data?.videoUrl || data?.videoData || null;
                node = new VideoResultNode().create(nodeId, x, y, vidData, data?.sourceNode, callbacks);
                if (node) {
                    if (data?.prompt) node.data.prompt = data.prompt;
                    if (data?.model)  node.data.model  = data.model;
                    node.updateMeta?.();
                }
                break;
            }
            case 'result': {
                const imgData = data?.imageUrl || data?.imageData;
                node = new ResultNode().create(nodeId, x, y, imgData, data?.sourceNode, callbacks);
                if (node) {
                    if (data?.prompt) node.data.prompt = data.prompt;
                    if (data?.model)  node.data.model  = data.model;
                    if (data?.svgData) node.data.svgData = data.svgData;
                    node.updateMeta?.();
                    node.syncSvgUI?.();
                }
                break;
            }
        }

        if (node) {
            // Restore data if provided (e.g. from load or clone)
            if (data) {
                Object.assign(node.data, data);
                
                // Update UI based on restored data
                if (type === 'prompt') {
                    if (data.prompt) node.element.querySelector('textarea').value = data.prompt;
                    if (data.aspectRatio) {
                        const aspectRatioSelect = node.element.querySelector('.aspect-ratio-select');
                        if (aspectRatioSelect) aspectRatioSelect.value = data.aspectRatio;
                        const aspectRestoreBtn = node.element.querySelector('.aspect-restore-btn');
                        if (aspectRestoreBtn) aspectRestoreBtn.style.display = data.aspectRatio === 'original' ? 'none' : '';
                    }
                    if (data.model) {
                        const modelSelect = node.element.querySelector('.model-select');
                        if (modelSelect) modelSelect.value = data.model;
                    }
                    const resolutionSelect = node.element.querySelector('.resolution-select');
                    if (resolutionSelect) {
                        const has8k = (node.data.model || '') === 'gemini-nano-banana-3';
                        const opt8k = resolutionSelect.querySelector('option[value="8k"]');
                        if (opt8k) {
                            opt8k.disabled = !has8k;
                            opt8k.hidden = !has8k;
                        }
                        if (!has8k && node.data.resolution === '8k') {
                            node.data.resolution = '4k';
                        }
                        if (node.data.resolution) resolutionSelect.value = node.data.resolution;
                    }
                    if (data.outputFormat) {
                        const outputFormatSelect = node.element.querySelector('.output-format-select');
                        if (outputFormatSelect) outputFormatSelect.value = data.outputFormat;
                    }
                    // FLUX.2 [flex] params + row visibility
                    const fluxFlexRow = node.element.querySelector('.flux-flex-row');
                    if (fluxFlexRow) {
                        const stepsInput = node.element.querySelector('.flux-steps');
                        const guidanceInput = node.element.querySelector('.flux-guidance');
                        if (stepsInput && data.steps != null) stepsInput.value = data.steps;
                        if (guidanceInput && data.guidance != null) guidanceInput.value = data.guidance;
                        fluxFlexRow.style.display = data.model === 'flux-2-flex' ? '' : 'none';
                    }
                    // OpenAI GPT Image params + row visibility
                    const openaiOptsRow = node.element.querySelector('.openai-opts-row');
                    if (openaiOptsRow) {
                        const qSel = node.element.querySelector('.openai-quality-select');
                        const cSel = node.element.querySelector('.openai-complexity-select');
                        if (qSel && data.quality) qSel.value = data.quality;
                        if (cSel && data.complexity != null) cSel.value = data.complexity;
                        const m = data.model || '';
                        const isOpenAI = m.startsWith('gpt-image-') || m === 'chatgpt-image-latest';
                        openaiOptsRow.style.display = isOpenAI ? '' : 'none';
                        if (isOpenAI) {
                            const hasExtQuality = m.startsWith('gpt-image-2.5-') || m.startsWith('gpt-image-2.6-');
                            qSel?.querySelectorAll('option[value="xhigh"], option[value="max"]').forEach(o => {
                                o.disabled = !hasExtQuality;
                                o.hidden = !hasExtQuality;
                            });
                            if (!hasExtQuality && qSel && (qSel.value === 'xhigh' || qSel.value === 'max')) {
                                node.data.quality = 'high';
                                qSel.value = 'high';
                            }
                            const hasComplexity = m.startsWith('gpt-image-2.6-');
                            if (cSel) cSel.style.display = hasComplexity ? '' : 'none';
                            openaiOptsRow.style.gridTemplateColumns = hasComplexity ? '1fr 1fr' : '1fr';
                        }
                    }
                    this.updateGenerateButton(node);
                } else if (type === 'action') {
                    if (data.action) {
                        const actionSelect = node.element.querySelector('.action-select');
                        if (actionSelect) actionSelect.value = data.action;
                    }
                    this.updateGenerateButton(node);
                } else if (type === 'threed') {
                    if (node.restoreViewer && node.data.modelData && node.data.modelType) {
                        node.restoreViewer().catch(console.error);
                    }
                } else if (['video', 'format', 'imageto3d', 'comp', 'layer3d', 'outpaint', 'chat', 'compare', 'nanobanana3'].includes(type)) {
                    node.syncSettingsUI?.();
                    this.updateGenerateButton(node);
                } else if (type === 'result') {
                    node.syncSvgUI?.();
                } else if (type === 'videoresult') {
                    node.updateMeta?.();
                }
            }

            // Restore star state from loaded data
            if (node.data.starred) {
                node.element.classList.add('starred');
                const starBtn = node.element.querySelector('.star-btn');
                if (starBtn) starBtn.classList.add('starred');
            }

            this.nodes.push(node);
            this.nodeCanvas.appendChild(node.element);
            this.uiManager.updateStatus(`${type.charAt(0).toUpperCase() + type.slice(1)} node created`);
        }
        return node;
    }

    removeNode(nodeId) {
        const nodeIndex = this.nodes.findIndex(n => n.id === nodeId);
        if (nodeIndex === -1) return;

        const nodeToRemove = this.nodes[nodeIndex];
        if (nodeToRemove.data?._cleanup3d) nodeToRemove.data._cleanup3d();
        
        // Clean up references in other nodes
        this.nodes.forEach(otherNode => {
            if (otherNode.id === nodeId) return;
            // Logic to remove references (connectedImages, etc.)
            // This should be moved to a shared helper or handled here
            this.cleanupNodeReferences(otherNode, nodeId);
        });

        nodeToRemove.element.remove();
        this.nodes.splice(nodeIndex, 1);
        this.selectedNodes.delete(nodeId);

        // Remove associated connections
        this.connectionManager.removeConnectionsForNode(nodeId);

        this.uiManager.updateStatus('Node removed');
    }

    cleanupNodeReferences(node, removedNodeId) {
        // Implementation from script.js removeNode function
        if (node.data.connectedImages) {
            const initialLength = node.data.connectedImages.length;
            node.data.connectedImages = node.data.connectedImages.filter(n => n.id !== removedNodeId);
            if (node.data.connectedImages.length !== initialLength) {
                this.updateGenerateButton(node);
                if (node.updateModeLabel) node.updateModeLabel();
            }
        }
        // ... (other cleanup logic)
    }

    startDrag(e, node) {
        if (e.shiftKey) {
            // Shift-click: toggle this node in selection, don't drag
            if (this.selectedNodes.has(node.id)) {
                this.selectedNodes.delete(node.id);
                node.element.classList.remove('selected');
            } else {
                this.selectedNodes.add(node.id);
                node.element.classList.add('selected');
            }
            return;
        }

        // If clicking a node that isn't selected, clear selection and select only this one
        if (!this.selectedNodes.has(node.id)) {
            this.clearSelection();
            this.selectedNodes.add(node.id);
            node.element.classList.add('selected');
        }

        this.isDragging = true;
        this.draggedNode = node;
        // Capture pointer so move/up fire even when finger leaves the element
        try { node.element.setPointerCapture(e.pointerId); } catch {}

        const container = this.canvasManager.container.getBoundingClientRect();
        const zoom = this.canvasManager.zoom;
        const panX = this.canvasManager.panX;
        const panY = this.canvasManager.panY;

        const mouseCanvasX = (e.clientX - container.left) / zoom - panX;
        const mouseCanvasY = (e.clientY - container.top) / zoom - panY;

        // Store per-node drag offsets for all selected nodes
        this.multiDragOffsets.clear();
        for (const id of this.selectedNodes) {
            const n = this.nodes.find(nd => nd.id === id);
            if (n) {
                this.multiDragOffsets.set(id, {
                    x: mouseCanvasX - n.position.x,
                    y: mouseCanvasY - n.position.y
                });
            }
        }

        this.dragOffset.x = mouseCanvasX - node.position.x;
        this.dragOffset.y = mouseCanvasY - node.position.y;
        node.element.style.zIndex = 1000;
    }

    clearSelection() {
        for (const id of this.selectedNodes) {
            const n = this.nodes.find(nd => nd.id === id);
            if (n) n.element.classList.remove('selected');
        }
        this.selectedNodes.clear();
    }

    handleMouseMove(e) {
        if (this.isResizing && this.resizedNode) {
            const zoom = this.canvasManager.zoom;
            const el = this.resizedNode.element;
            const deltaX = (e.clientX - this.resizeStart.x) / zoom;
            const deltaY = (e.clientY - this.resizeStart.y) / zoom;

            el.style.width = `${Math.max(MIN_NODE_WIDTH, this.resizeStart.width + deltaX)}px`;

            // Any node resizes vertically too, but only once the drag actually
            // moves on that axis — a purely horizontal drag leaves the height auto.
            if (Math.abs(deltaY) > 2 || el.classList.contains('node-free-height')) {
                el.classList.add('node-free-height');
                el.style.height = `${Math.max(MIN_NODE_HEIGHT, this.resizeStart.height + deltaY)}px`;
            }

            this.connectionManager.drawConnections();
            return;
        }

        if (this.isDragging && this.draggedNode) {
            const container = this.canvasManager.container.getBoundingClientRect();
            const zoom = this.canvasManager.zoom;
            const panX = this.canvasManager.panX;
            const panY = this.canvasManager.panY;

            const mouseCanvasX = (e.clientX - container.left) / zoom - panX;
            const mouseCanvasY = (e.clientY - container.top) / zoom - panY;

            // Move all selected nodes together
            for (const id of this.selectedNodes) {
                const n = this.nodes.find(nd => nd.id === id);
                const offset = this.multiDragOffsets.get(id);
                if (n && offset) {
                    n.position.x = mouseCanvasX - offset.x;
                    n.position.y = mouseCanvasY - offset.y;
                    n.element.style.left = `${n.position.x}px`;
                    n.element.style.top = `${n.position.y}px`;
                }
            }

            this.connectionManager.drawConnections();
        }

        // Update marquee rect
        if (this.isMarquee && this.marqueeEl) {
            const container = this.canvasManager.container.getBoundingClientRect();
            const x1 = Math.min(this.marqueeStart.x, e.clientX) - container.left;
            const y1 = Math.min(this.marqueeStart.y, e.clientY) - container.top;
            const w = Math.abs(e.clientX - this.marqueeStart.x);
            const h = Math.abs(e.clientY - this.marqueeStart.y);
            this.marqueeEl.style.left   = x1 + 'px';
            this.marqueeEl.style.top    = y1 + 'px';
            this.marqueeEl.style.width  = w + 'px';
            this.marqueeEl.style.height = h + 'px';
        }
    }

    handleMouseUp(e) {
        if (this.isResizing) {
            if (this.resizedNode) {
                // Persist final size for serialization
                const el = this.resizedNode.element;
                this.resizedNode.data.nodeWidth = el.offsetWidth;
                if (el.classList.contains('node-free-height')) {
                    this.resizedNode.data.nodeHeight = el.offsetHeight;
                    this.resizedNode.data.freeHeight = true;
                }
            }
            this.isResizing = false;
            this.resizedNode = null;
        }

        if (this.isDragging && this.draggedNode) {
            this.draggedNode.element.style.zIndex = '';
        }
        this.isDragging = false;
        this.draggedNode = null;

        // Finish marquee selection
        if (this.isMarquee) {
            this.isMarquee = false;
            if (this.marqueeEl) {
                this.marqueeEl.style.display = 'none';
                this.marqueeEl.style.width = '0';
                this.marqueeEl.style.height = '0';
            }
            // Only select if the marquee had meaningful size (avoid accidental tiny drags)
            const w = Math.abs(e.clientX - this.marqueeStart.x);
            const h = Math.abs(e.clientY - this.marqueeStart.y);
            if (w > 6 || h > 6) {
                this._selectNodesInMarquee(e);
            } else {
                // Plain click on empty canvas — clear selection
                this.clearSelection();
            }
        }
    }

    setupMarquee() {
        const canvas = document.getElementById('connectionCanvas');
        const container = document.querySelector('.canvas-container');
        if (!canvas || !container) return;

        // Create marquee overlay element
        this.marqueeEl = document.createElement('div');
        this.marqueeEl.className = 'marquee-rect';
        container.appendChild(this.marqueeEl);

        canvas.addEventListener('pointerdown', (e) => {
            if (e.pointerType === 'touch' || e.pointerType === 'pen') return; // touch: pan, not marquee
            if (e.button !== 0) return;
            if (this.connectionManager.isConnecting) return;
            if (this.canvasManager.isSpaceDown) return;
            // Alt-drag (or an armed area) draws a work area instead of selecting
            if (this.areaManager?.handleBackgroundPointerDown(e)) {
                e.preventDefault();
                return;
            }
            e.preventDefault();
            this.isMarquee = true;
            this.marqueeStart = { x: e.clientX, y: e.clientY };
            const rect = container.getBoundingClientRect();
            this.marqueeEl.style.left   = (e.clientX - rect.left) + 'px';
            this.marqueeEl.style.top    = (e.clientY - rect.top) + 'px';
            this.marqueeEl.style.width  = '0';
            this.marqueeEl.style.height = '0';
            this.marqueeEl.style.display = 'block';
        });
    }

    _selectNodesInMarquee(upEvent) {
        const container = this.canvasManager.container.getBoundingClientRect();
        const zoom = this.canvasManager.zoom;
        const panX = this.canvasManager.panX;
        const panY = this.canvasManager.panY;

        // Marquee bounds in screen coords → canvas coords
        const sx1 = Math.min(this.marqueeStart.x, upEvent.clientX);
        const sy1 = Math.min(this.marqueeStart.y, upEvent.clientY);
        const sx2 = Math.max(this.marqueeStart.x, upEvent.clientX);
        const sy2 = Math.max(this.marqueeStart.y, upEvent.clientY);

        const cx1 = (sx1 - container.left) / zoom - panX;
        const cy1 = (sy1 - container.top)  / zoom - panY;
        const cx2 = (sx2 - container.left) / zoom - panX;
        const cy2 = (sy2 - container.top)  / zoom - panY;

        if (!upEvent.shiftKey) this.clearSelection();

        for (const n of this.nodes) {
            const nx1 = n.position.x;
            const ny1 = n.position.y;
            const nx2 = nx1 + (n.element ? n.element.offsetWidth  : 220);
            const ny2 = ny1 + (n.element ? n.element.offsetHeight : 120);
            // Overlap test
            if (nx2 > cx1 && nx1 < cx2 && ny2 > cy1 && ny1 < cy2) {
                this.selectedNodes.add(n.id);
                n.element.classList.add('selected');
            }
        }
    }

    startResize(e, node) {
        this.isResizing = true;
        this.resizedNode = node;
        
        this.resizeStart.x = e.clientX;
        this.resizeStart.y = e.clientY;
        this.resizeStart.width = node.element.offsetWidth;
        this.resizeStart.height = node.element.offsetHeight;
        this.resizeStart.imageWidth = node.data.imageWidth || 250;
    }

    updateGenerateButton(node) {
        const generateBtn = node.element.querySelector('.generate-btn');
        if (!generateBtn) return;
        
        // Only count images DIRECTLY connected to this node
        let totalImages = node.data.connectedImages ? node.data.connectedImages.length : 0;
        
        const hasImages = totalImages > 0;
        
        let hasContent = false;
        if (['prompt', 'video', 'format', 'outpaint'].includes(node.type)) {
            hasContent = node.data.prompt && node.data.prompt.trim().length > 0;
        } else if (node.type === 'action') {
            hasContent = node.data.action && node.data.action.trim().length > 0;
        }

        // Enable button if there's content (with or without images)
        generateBtn.disabled = !hasContent;

        // Nano Banana 3 dedicated node: mode-aware validation and labels
        if (node.type === 'nanobanana3') {
            const mode = node.data.nb3Mode || 'alpha';
            const connectedPromptText = (node.data.connectedPrompts || []).some(p => (p.data.prompt || '').trim().length > 0);
            const hasPrompt = (node.data.prompt || '').trim().length > 0 || connectedPromptText;
            const firstImg = (node.data.connectedImages || [])[0];
            const hasMask = !!firstImg?.data?.maskData || totalImages >= 2;
            const resLabels = { standard: '1K', hd: '2K', '4k': '4K', '8k': '8K' };
            if (mode === 'upscale') {
                generateBtn.disabled = !hasImages;
                generateBtn.textContent = hasImages
                    ? `Upscale → ${resLabels[node.data.resolution] || '4K'}`
                    : 'Upscale (connect an image)';
            } else if (mode === 'decompose') {
                generateBtn.disabled = !hasImages || !hasPrompt;
                generateBtn.textContent = hasImages
                    ? `Decompose (${node.data.nb3Layers || 4} layers)`
                    : 'Decompose (connect an image)';
            } else if (mode === 'mask') {
                generateBtn.disabled = !hasImages || !hasMask || !hasPrompt;
                generateBtn.textContent = !hasImages
                    ? 'Hard Mask (connect an image)'
                    : !hasMask ? 'Hard Mask (paint or connect mask)'
                    : 'Hard Mask Edit';
            } else if (mode === 'svg') {
                generateBtn.disabled = !hasPrompt;
                generateBtn.textContent = 'Generate SVG';
            } else {
                generateBtn.disabled = !hasPrompt;
                const bg = node.data.nb3Background || 'transparent';
                const tag = bg === 'transparent' ? 'RGBA' : 'Image';
                generateBtn.textContent = hasImages ? `Generate ${tag} (${totalImages} img)` : `Generate ${tag}`;
            }
            return;
        }

        // Chat: needs text; label shows the model
        if (node.type === 'chat') {
            generateBtn.disabled = !(node.data.prompt && node.data.prompt.trim());
            generateBtn.textContent = 'Send';
            const mi = node.element.querySelector('.model-indicator');
            if (mi) mi.textContent = CHAT_MODELS[node.data.model]?.label || node.data.model;
            return;
        }

        // Image → 3D: needs a source image, nothing else
        if (node.type === 'imageto3d') {
            generateBtn.disabled = !hasImages;
            generateBtn.textContent = hasImages ? 'Generate 3D' : 'Generate 3D (connect an image)';
            const mi = node.element.querySelector('.model-indicator');
            if (mi) mi.textContent = IMAGE_TO_3D_MODELS[node.data.model]?.label || node.data.model;
            return;
        }

        // Video nodes: no chaining; label reflects the frame mode
        if (node.type === 'video') {
            const mode = node.effectiveFrameMode ? node.effectiveFrameMode()
                : (totalImages === 0 ? 'text' : totalImages === 1 ? 'first' : 'both');
            generateBtn.textContent = mode === 'text' ? 'Generate Video'
                : mode === 'first' ? 'Generate Video (image → video)'
                : 'Generate Video (first + last frame)';
            const vi = node.element.querySelector('.model-indicator');
            if (vi) vi.textContent = VIDEO_MODELS[node.data.model]?.label || node.data.model;
            return;
        }

        // Update button text
        const ownText = ['prompt', 'format', 'outpaint'].includes(node.type) ? (node.data.prompt || '') : (node.data.action || '');
        const chainSteps = ownText.split('#').map(s => s.trim()).filter(Boolean).length;
        if (node.type === 'format') {
            generateBtn.textContent = hasImages
                ? `Change Format → ${node.data.targetFormat || ''}`
                : 'Change Format (connect an image)';
            generateBtn.disabled = !hasContent || !hasImages; // needs a source image
        } else if (node.type === 'outpaint') {
            const ready = hasImages && !!node.data.imageData;
            const size = `${node.data.originalWidth}×${node.data.originalHeight}`;
            if (!ready) {
                generateBtn.textContent = 'Outpaint (connect an image)';
            } else if (node.data.cropOnly) {
                // Nothing to paint — this one is cut locally, so it needs no prompt
                generateBtn.textContent = `Crop → ${size}`;
            } else {
                generateBtn.textContent = `Outpaint → ${size}`;
            }
            generateBtn.disabled = !ready || (!node.data.cropOnly && !hasContent);
        } else if (chainSteps > 1) {
            generateBtn.textContent = `Generate chain (${chainSteps} steps)`;
        } else if (hasImages) {
            generateBtn.textContent = `Generate (${totalImages} image${totalImages > 1 ? 's' : ''})`;
        } else {
            generateBtn.textContent = 'Generate Image';
        }

        // Update model indicator if present
        const modelIndicator = node.element.querySelector('.model-indicator');
        if (modelIndicator && node.data.model) {
            if (node.data.model === 'gemini-nano-banana-3') modelIndicator.textContent = 'Nano Banana 3';
            else if (node.data.model === 'gemini-3.1-flash-image' || node.data.model === 'gemini-3.1-flash-image-preview') modelIndicator.textContent = 'Nano Banana Flash';
            else if (node.data.model === 'gemini-3-pro-image' || node.data.model === 'gemini-3-pro-image-preview') modelIndicator.textContent = 'Nano Banana Pro';
            else if (node.data.model === 'gemini-2.5-flash-image') modelIndicator.textContent = 'Nano Banana';
            else if (node.data.model === 'imagen-4.0-ultra-generate-001') modelIndicator.textContent = 'Imagen Ultra';
            else if (node.data.model === 'imagen-4.0-fast-generate-001') modelIndicator.textContent = 'Imagen Fast';
            else if (node.data.model === 'gpt-image-2.6-sunburst') modelIndicator.textContent = 'GPT Image 2.6 Sunburst';
            else if (node.data.model === 'gpt-image-2.6-flare') modelIndicator.textContent = 'GPT Image 2.6 Flare';
            else if (node.data.model === 'gpt-image-2.5-sunburst') modelIndicator.textContent = 'GPT Image 2.5 Sunburst';
            else if (node.data.model === 'gpt-image-2.5-flare') modelIndicator.textContent = 'GPT Image 2.5 Flare';
            else if (node.data.model === 'gpt-image-2-2026-04-21' || node.data.model === 'gpt-image-2') modelIndicator.textContent = 'GPT Image 2';
            else if (node.data.model === 'gpt-image-1.5') modelIndicator.textContent = 'GPT Image 1.5';
            else if (node.data.model === 'gpt-image-1-mini') modelIndicator.textContent = 'GPT Image 1 mini';
            else if (node.data.model === 'chatgpt-image-latest') modelIndicator.textContent = 'ChatGPT Image';
            else if (node.data.model === 'flux-2-pro-preview') modelIndicator.textContent = 'FLUX.2 Pro';
            else if (node.data.model === 'flux-2-pro') modelIndicator.textContent = 'FLUX.2 Pro (fixed)';
            else if (node.data.model === 'flux-2-flex') modelIndicator.textContent = 'FLUX.2 Flex';
            else if (node.data.model === 'flux-2-klein-9b-preview') modelIndicator.textContent = 'FLUX.2 Klein';
            else if (node.data.model === 'flux-2-klein-9b') modelIndicator.textContent = 'FLUX.2 Klein (fixed)';
            else if (node.data.model === 'flux-2-max') modelIndicator.textContent = 'FLUX.2 Max';
            else modelIndicator.textContent = imageModelLabel(node.data.model) || node.data.model;
        }
    }

    _placeResultNode(sourceNode, apiResult, offsetSteps = 0, offsetY = null) {
        const existingResults = this.nodes.filter(n =>
            n.type === 'result' && n.data.sourcePromptNode === sourceNode
        );
        const resultX = sourceNode.position.x + sourceNode.element.offsetWidth + 50 + offsetSteps * (400 + 50);
        const resultY = offsetY !== null ? sourceNode.position.y + offsetY : sourceNode.position.y + existingResults.length * 20;
        const resultNode = this.createNode('result', resultX, resultY, {
            imageUrl: apiResult.image,
            sourceNode,
            prompt: apiResult.prompt,
            model: apiResult.model,
            svgData: apiResult.svg || null
        });
        this.connectionManager.createConnection(sourceNode.id, resultNode.id, 'output', 'input');
        if (apiResult.creditsRemaining !== undefined) {
            const el = document.getElementById('userCredits');
            if (el) el.textContent = `${apiResult.creditsRemaining} credit${apiResult.creditsRemaining !== 1 ? 's' : ''}`;
        }
        return resultNode;
    }

    _placeVideoResultNode(sourceNode, apiResult) {
        const existing = this.nodes.filter(n =>
            n.type === 'videoresult' && n.data.sourcePromptNode === sourceNode
        );
        const x = sourceNode.position.x + sourceNode.element.offsetWidth + 50;
        const y = sourceNode.position.y + existing.length * 20;
        const resultNode = this.createNode('videoresult', x, y, {
            videoUrl: apiResult.video,
            sourceNode,
            prompt: apiResult.prompt,
            model: apiResult.model
        });
        this.connectionManager.createConnection(sourceNode.id, resultNode.id, 'output', 'input');
        if (apiResult.creditsRemaining !== undefined) {
            const el = document.getElementById('userCredits');
            if (el) el.textContent = `${apiResult.creditsRemaining} credit${apiResult.creditsRemaining !== 1 ? 's' : ''}`;
        }
        return resultNode;
    }

    _place3DResultNode(sourceNode, apiResult) {
        const existing = this.nodes.filter(n => n.type === 'threed' && n.data.sourcePromptNode === sourceNode);
        const x = sourceNode.position.x + sourceNode.element.offsetWidth + 50;
        const y = sourceNode.position.y + existing.length * 20;
        const threed = this.createNode('threed', x, y, {
            modelData: apiResult.modelData,
            modelType: apiResult.modelType,
            modelName: apiResult.modelName,
            sourcePromptNode: sourceNode,
            prompt: apiResult.prompt,
            model: apiResult.model
        });
        this.connectionManager.createConnection(sourceNode.id, threed.id, 'output', 'input');
        if (apiResult.creditsRemaining !== undefined) {
            const el = document.getElementById('userCredits');
            if (el) el.textContent = `${apiResult.creditsRemaining} credit${apiResult.creditsRemaining !== 1 ? 's' : ''}`;
        }
        return threed;
    }

    // Turn an assistant reply into a Prompt node, wired to the chat's images
    createPromptFromChat(chatNode, text) {
        const existing = this.nodes.filter(n => n.type === 'prompt' && n.data.fromChatId === chatNode.id);
        const x = chatNode.position.x + chatNode.element.offsetWidth + 50;
        const y = chatNode.position.y + existing.length * 30;
        const promptNode = this.createNode('prompt', x, y, { prompt: text, fromChatId: chatNode.id });
        const ta = promptNode.element.querySelector('textarea');
        if (ta) { ta.value = text; ta.dispatchEvent(new Event('input')); }
        for (const img of chatNode.data.connectedImages || []) {
            this.connectionManager.createConnection(img.id, promptNode.id, 'output', 'input');
        }
        this.updateGenerateButton(promptNode);
        this.uiManager.updateStatus('Prompt node created from reply', '#27ae60');
        return promptNode;
    }

    async handleGenerateImage(node) {
        if (node.type === 'nanobanana3') {
            const result = await this.apiManager.generateNanoBanana3(node);
            if (!result.success) return;
            const outImages = result.images || (result.image ? [result.image] : []);
            if (outImages.length > 1) {
                const layerNodes = outImages.map((imgUrl, idx) => this._placeResultNode(node, {
                    ...result,
                    image: imgUrl,
                    svg: idx === 0 ? result.svg : null,
                    prompt: `Layer ${idx + 1}/${outImages.length} — ${result.prompt || ''}`.trim()
                }, 0, idx * 240));
                const stackTarget = node.data.nb3StackTarget ?? (node.data.nb3WireComp === false ? 'none' : 'layer3d');
                if (node.data.nb3Mode === 'decompose' && stackTarget !== 'none') {
                    const targetX = node.position.x + node.element.offsetWidth + 500;
                    const targetY = node.position.y;
                    if (stackTarget === 'layer3d') {
                        const l3dNode = this.createNode('layer3d', targetX, targetY);
                        if (l3dNode) {
                            for (const ln of layerNodes) {
                                this.connectionManager.createConnection(ln.id, l3dNode.id, 'output', 'input');
                            }
                            l3dNode.refresh?.();
                        }
                    } else if (stackTarget === 'comp') {
                        const compNode = this.createNode('comp', targetX, targetY);
                        if (compNode) {
                            for (const ln of layerNodes) {
                                this.connectionManager.createConnection(ln.id, compNode.id, 'output', 'input');
                            }
                            for (const layer of compNode.data.layers || []) {
                                layer.scale = 1;
                                layer.x = 0.5;
                                layer.y = 0.5;
                            }
                            compNode.syncSettingsUI?.();
                        }
                    }
                }
                this.uiManager.updateStatus(`Decomposed into ${outImages.length} layers!`, '#27ae60');
            } else if (outImages.length === 1) {
                this._placeResultNode(node, { ...result, image: outImages[0] });
                this.uiManager.updateStatus(result.svg ? 'Layered SVG + PNG generated!' : 'Image generated!', '#27ae60');
            }
            return;
        }

        if (node.type === 'chat') {
            await this.apiManager.chat(node);
            return;
        }

        if (node.type === 'imageto3d') {
            const result = await this.apiManager.generate3D(node);
            if (result.success && result.modelData) {
                this._place3DResultNode(node, result);
                this.uiManager.updateStatus('3D model generated!', '#27ae60');
            }
            return;
        }

        if (node.type === 'video') {
            const result = await this.apiManager.generateVideo(node);
            if (result.success && result.video) {
                this._placeVideoResultNode(node, result);
                this.uiManager.updateStatus('Video generated!', '#27ae60');
            }
            return;
        }

        // An outpaint frame that only crops has already produced the final image
        // on its own canvas — sending it through a model would cost credits and
        // repaint pixels that are correct.
        if (node.type === 'outpaint' && node.data.cropOnly && node.data.imageData) {
            this._placeResultNode(node, {
                image: node.data.imageData,
                prompt: `Cropped to ${node.data.originalWidth}×${node.data.originalHeight}`,
                model: 'crop'
            });
            this.uiManager.updateStatus(
                `Cropped to ${node.data.originalWidth}×${node.data.originalHeight}`, '#27ae60');
            return;
        }

        // Detect # chain separator in the node's own prompt/action text
        const ownText = ['prompt', 'format', 'outpaint'].includes(node.type) ? (node.data.prompt || '') : (node.data.action || '');
        const chainParts = ownText.split('#').map(s => s.trim()).filter(Boolean);

        if (chainParts.length <= 1) {
            // Normal single generation
            const result = await this.apiManager.generateImage(node);
            if (result.success && result.image) {
                this._placeResultNode(node, result);
                this.uiManager.updateStatus('Image generated!', '#27ae60');
            }
            return;
        }

        // --- Chained generation ---
        const generateBtn = node.element.querySelector('.generate-btn');
        generateBtn.disabled = true;

        // Build prefix from connected prompts (applied to first step only)
        const connectedPrefix = (node.data.connectedPrompts || [])
            .map(p => p.data.prompt?.trim()).filter(Boolean).join(', ');

        // Seed images from connected image nodes
        let currentImageDatas = (node.data.connectedImages || [])
            .map(n => n.data.imageData).filter(Boolean);

        let prevNode = node;
        try {
            for (let i = 0; i < chainParts.length; i++) {
                const stepPrompt = (i === 0 && connectedPrefix)
                    ? `${connectedPrefix}, ${chainParts[i]}`
                    : chainParts[i];

                this.uiManager.updateStatus(
                    `Chain ${i + 1}/${chainParts.length}: ${stepPrompt.slice(0, 50)}…`, '#667eea');
                generateBtn.innerHTML = `<span class="loading"></span> ${i + 1}/${chainParts.length}`;

                const { sourceWidth, sourceHeight } = this.apiManager._sourceDimensions(node);
                const apiResult = await this.apiManager.callAPI(
                    stepPrompt, currentImageDatas,
                    node.data.model, node.data.aspectRatio || 'original',
                    node.data.resolution || 'hd', node.data.outputFormat || 'jpg',
                    node.data.steps, node.data.guidance,
                    sourceWidth, sourceHeight
                );
                apiResult.prompt = stepPrompt;
                apiResult.model = node.data.model;

                const resultNode = this._placeResultNode(prevNode, apiResult, i === 0 ? 0 : 0);
                prevNode = resultNode;
            }
            this.uiManager.updateStatus('Chain complete!', '#27ae60');
        } catch (err) {
            this.uiManager.updateStatus(`Chain failed: ${err.message}`, '#e74c3c');
            alert(`Chain generation failed: ${err.message}`);
        } finally {
            generateBtn.disabled = false;
            generateBtn.textContent = chainParts.length > 1
                ? `Generate (${chainParts.length} steps)`
                : 'Generate Image';
            this.updateGenerateButton(node);
        }
    }


    handleImageFile(file, node) {
        // ... Logic from script.js
        // Logic: check size, read file, update node data, update UI
        // This might belong in NodeManager or APIManager?
        // Since it modifies node data and UI, NodeManager is fine.
        
        const MAX_FILE_SIZE_MB = 10;
        const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
        
        if (file.size > MAX_FILE_SIZE_BYTES) {
            alert('Image too large');
            return;
        }
        
        const reader = new FileReader();
        reader.onload = (e) => {
            const img = document.createElement('img');
            img.src = e.target.result;
            img.draggable = false;
            img.addEventListener('dragstart', (ev) => ev.preventDefault());
            img.onload = () => {
                node.data.image = img;
                node.data.imageData = e.target.result;
                node.data.originalWidth = img.naturalWidth;
                node.data.originalHeight = img.naturalHeight;
                node.data.imageWidth = null;
                node.element.style.width = '400px';

                // Read embedded iTXt metadata (prompt/model) if present
                const meta = this._readPNGMetadata(e.target.result);
                if (meta.prompt) node.data.prompt = meta.prompt;
                if (meta.model)  node.data.model  = meta.model;

                // Update DOM
                const content = node.element.querySelector('.node-content');
                content.innerHTML = ''; // Clear dropzone

                const wrapper = document.createElement('div');
                wrapper.className = 'image-wrapper';
                wrapper.appendChild(img);

                // Show metadata overlay if recovered from PNG — visible by default, click to hide
                if (meta.prompt || meta.model) {
                    const metaEl = document.createElement('div');
                    metaEl.className = 'result-meta result-meta-has-data result-meta-visible';
                    metaEl.innerHTML = `
                        <div class="result-meta-prompt"></div>
                        <div class="result-meta-model"></div>
                        <button class="result-meta-copy" title="Copy prompt">copy</button>
                    `;
                    // PNG text chunks are untrusted — set as text, never as markup
                    metaEl.querySelector('.result-meta-prompt').textContent = meta.prompt || '';
                    metaEl.querySelector('.result-meta-model').textContent = meta.model || '';
                    metaEl.querySelector('.result-meta-copy').addEventListener('click', (e) => {
                        e.stopPropagation();
                        // capture before the async boundary — currentTarget is null after dispatch
                        const btn = e.currentTarget;
                        navigator.clipboard.writeText(meta.prompt || '').then(() => {
                            btn.textContent = 'copied';
                            setTimeout(() => { btn.textContent = 'copy'; }, 1500);
                        });
                    });
                    wrapper.appendChild(metaEl);
                    bindPromptOverlayToggle(node.element, metaEl);
                }

                content.appendChild(wrapper);
                this._setupDrawOverlay(node, wrapper);
                this._setupImageTextInput(node, content, node.data.overlayText);

                // Show clear button
                const clearBtn = node.element.querySelector('.clear-button');
                if (clearBtn) clearBtn.style.display = '';

                // Add action buttons as hover overlay
                this.addNodeActionButtons(node, content);
                
                this.uiManager.updateStatus('Image loaded successfully', '#27ae60');
            };
        };
        reader.readAsDataURL(file);
    }

    addNodeActionButtons(node, container) {
        const actionButtons = document.createElement('div');
        actionButtons.className = 'image-actions';
        actionButtons.innerHTML = `
            <button class="icon-btn star-btn" title="Star"><svg class="icon"><use href="#i-star"/></svg></button>
            <button class="icon-btn meta-btn" title="Prompt / model"><svg class="icon"><use href="#i-chat"/></svg></button>
            <button class="icon-btn lightbox-btn" title="View Full Size"><svg class="icon"><use href="#i-maximize"/></svg></button>
            <button class="icon-btn download-btn" title="Download"><svg class="icon"><use href="#i-download"/></svg></button>
            <button class="icon-btn icon-btn-std" title="Toggle size: standard / large"><svg class="icon"><use href="#i-fit"/></svg></button>
            <button class="icon-btn draw-toggle-btn" title="Draw / Annotate"><svg class="icon"><use href="#i-pencil"/></svg></button>
            <button class="icon-btn node-clone" title="Clone Node"><svg class="icon"><use href="#i-copy"/></svg></button>
        `;
        // Append inside image-wrapper so the overlay sits on the image
        const wrapper = container.querySelector('.image-wrapper') || container;
        wrapper.appendChild(actionButtons);

        actionButtons.querySelector('.node-clone').addEventListener('click', () => this.cloneNode(node.id));
        const starBtn     = actionButtons.querySelector('.star-btn');
        const metaBtn     = actionButtons.querySelector('.meta-btn');
        const lightboxBtn = actionButtons.querySelector('.lightbox-btn');
        const downloadBtn = actionButtons.querySelector('.download-btn');
        const stdBtn = actionButtons.querySelector('.icon-btn-std');
        const drawBtn = actionButtons.querySelector('.draw-toggle-btn');

        starBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            node.data.starred = !node.data.starred;
            starBtn.classList.toggle('starred', node.data.starred);
            node.element.classList.toggle('starred', node.data.starred);
        });

        // Only meaningful when the image carries prompt metadata
        const metaEl = wrapper.querySelector('.result-meta');
        if (metaEl) {
            metaBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                metaEl.classList.toggle('result-meta-visible');
            });
        } else {
            metaBtn.remove();
        }

        lightboxBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.uiManager.openLightbox(node.data.imageData, node);
        });

        downloadBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.downloadImage(node.data.imageData, 'image.png', {
                prompt: node.data.prompt,
                model: node.data.model
            });
        });

        stdBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            // Toggle between the standard width and a large preview so the button always does something
            const w = node.element.offsetWidth;
            node.element.style.width = Math.abs(w - 400) < 4 ? '640px' : '400px';
        });

        drawBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const on = drawBtn.classList.toggle('active');
            if (node._drawToggle) node._drawToggle(on);
        });
    }

    _setupDrawOverlay(node, wrapper) {
        const img = wrapper.querySelector('img') || node.data.image;
        if (!img) return;

        const oc = document.createElement('canvas');
        oc.className = 'draw-overlay';
        oc.width = img.naturalWidth || 800;
        oc.height = img.naturalHeight || 600;
        oc.style.pointerEvents = 'none'; // explicit init; toggled by _drawToggle
        wrapper.appendChild(oc);
        node.data.drawCanvas = oc;

        // Restore saved mask
        if (node.data.maskData) {
            const mi = new Image();
            mi.onload = () => oc.getContext('2d').drawImage(mi, 0, 0);
            mi.src = node.data.maskData;
        }

        const tb = document.createElement('div');
        tb.className = 'draw-toolbar';
        tb.innerHTML = drawToolbarHTML({ collapse: true, done: true });
        wrapper.appendChild(tb);

        createDrawSurface({
            canvas: oc,
            toolbar: tb,
            onChange: () => {
                node.data.maskData = oc.toDataURL('image/png');
                for (const other of this.nodes) {
                    if (other.type === 'nanobanana3' && (other.data.connectedImages || []).includes(node)) {
                        other.updateModeLabel?.();
                    }
                }
            }
        });

        const collapseBtn = tb.querySelector('.draw-collapse-btn');
        collapseBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const collapsed = tb.classList.toggle('collapsed');
            collapseBtn.title = collapsed ? 'Expand toolbar' : 'Collapse toolbar';
        });

        // Called by the draw toggle button
        node._drawToggle = (on) => {
            oc.style.pointerEvents = on ? 'all' : 'none';
            oc.style.cursor = on ? 'crosshair' : '';
            tb.classList.toggle('active', on);
        };

        // Done — leave draw mode (mirrors the pencil toggle in the actions pill)
        tb.querySelector('.draw-done').addEventListener('click', (e) => {
            e.stopPropagation();
            node._drawToggle(false);
            node.element.querySelector('.draw-toggle-btn')?.classList.remove('active');
        });
    }

    // Delete everything currently selected. Falls back to the node under the
    // pointer so a single unselected node still responds to the Delete key.
    deleteSelectedNodes() {
        const ids = this.selectedNodes.size > 0
            ? [...this.selectedNodes]
            : (this.draggedNode ? [this.draggedNode.id] : []);
        if (!ids.length) return 0;

        for (const id of ids) this.removeNode(id);
        this.selectedNodes.clear();

        this.uiManager.updateStatus(`Removed ${ids.length} node${ids.length > 1 ? 's' : ''}`);
        return ids.length;
    }

    copySelectedNodes() {
        const ids = this.selectedNodes.size > 0
            ? [...this.selectedNodes]
            : (this.draggedNode ? [this.draggedNode.id] : []);
        if (!ids.length) return;
        this._clipboard = ids.map(id => {
            const n = this.nodes.find(nd => nd.id === id);
            return n ? { id, x: n.position.x, y: n.position.y } : null;
        }).filter(Boolean);
        this._pasteOffset = 1;
        this.uiManager.updateStatus(`Copied ${this._clipboard.length} node${this._clipboard.length > 1 ? 's' : ''}`, '#667eea');
    }

    pasteNodes() {
        if (!this._clipboard?.length) return;
        const offset = 30 * this._pasteOffset;
        this.clearSelection();
        for (const entry of this._clipboard) {
            const original = this.nodes.find(n => n.id === entry.id);
            if (!original) continue;
            // Temporarily move original to paste position, clone, then restore
            const savedX = original.position.x;
            const savedY = original.position.y;
            original.position.x = entry.x + offset;
            original.position.y = entry.y + offset;
            this.cloneNode(entry.id);
            original.position.x = savedX;
            original.position.y = savedY;
            // Select the new node (last created)
            const newNode = this.nodes[this.nodes.length - 1];
            if (newNode) {
                this.selectedNodes.add(newNode.id);
                newNode.element.classList.add('selected');
            }
        }
        this._pasteOffset++;
    }

    cloneNode(nodeId) {
        const originalNode = this.nodes.find(n => n.id === nodeId);
        if (!originalNode) return;

        const newPosition = {
            x: originalNode.position.x + 30,
            y: originalNode.position.y + 30
        };

        let newNode;
        
        // Clone data based on type
        switch (originalNode.type) {
            case 'image':
                newNode = this.createNode('image', newPosition.x, newPosition.y);
                if (originalNode.data.imageData) {
                    // Helper to convert data URL to file (or just set data directly if we allow)
                    // script.js used dataURLtoFile then handleImageFile.
                    // We can just set the data if we expose a method or modify data directly.
                    // But handleImageFile expects a File.
                    // Let's simulate it or just copy properties.
                    
                    // Direct copy seems easier for cloning
                    newNode.data.image = originalNode.data.image.cloneNode(true);
                    newNode.data.imageData = originalNode.data.imageData;
                    newNode.data.originalWidth = originalNode.data.originalWidth;
                    newNode.data.originalHeight = originalNode.data.originalHeight;
                    newNode.data.imageWidth = originalNode.data.imageWidth;
                    
                    // Re-render content
                    const content = newNode.element.querySelector('.node-content');
                    content.innerHTML = '';
                    const wrapper = document.createElement('div');
                    wrapper.className = 'image-wrapper';
                    newNode.data.image.style.width = `${newNode.data.imageWidth}px`;
                    wrapper.appendChild(newNode.data.image);
                    content.appendChild(wrapper);
                    if (originalNode.data.overlayText) {
                        newNode.data.overlayText = originalNode.data.overlayText;
                    }
                    this._setupDrawOverlay(newNode, wrapper);
                    this._setupImageTextInput(newNode, content, newNode.data.overlayText);
                    this.addNodeActionButtons(newNode, content);
                    const cloneClearBtn = newNode.element.querySelector('.clear-button');
                    if (cloneClearBtn) cloneClearBtn.style.display = '';
                }
                break;
            case 'compare':
                newNode = this.createNode('compare', newPosition.x, newPosition.y, {
                    split: originalNode.data.split, swap: originalNode.data.swap
                });
                break;
            case 'chat':
                newNode = this.createNode('chat', newPosition.x, newPosition.y, {
                    prompt: originalNode.data.prompt,
                    model: originalNode.data.model,
                    promptMode: originalNode.data.promptMode,
                    history: originalNode.data.history.map(m => ({ ...m }))
                });
                break;
            case 'outpaint':
                newNode = this.createNode('outpaint', newPosition.x, newPosition.y, {
                    pad: { ...(originalNode.data.pad || {}) },
                    presetMode: originalNode.data.presetMode,
                    prompt: originalNode.data.prompt,
                    promptEdited: originalNode.data.promptEdited,
                    model: originalNode.data.model,
                    resolution: originalNode.data.resolution,
                    outputFormat: originalNode.data.outputFormat
                });
                break;
            case 'imageto3d':
                newNode = this.createNode('imageto3d', newPosition.x, newPosition.y, {
                    model: originalNode.data.model,
                    prompt: originalNode.data.prompt,
                    quality: originalNode.data.quality,
                    seed: originalNode.data.seed
                });
                break;
            case 'format':
                newNode = this.createNode('format', newPosition.x, newPosition.y, {
                    targetFormat: originalNode.data.targetFormat,
                    formatOptions: { ...(originalNode.data.formatOptions || {}) },
                    prompt: originalNode.data.prompt,
                    promptEdited: originalNode.data.promptEdited,
                    model: originalNode.data.model,
                    resolution: originalNode.data.resolution,
                    outputFormat: originalNode.data.outputFormat
                });
                break;
            case 'video':
                newNode = this.createNode('video', newPosition.x, newPosition.y, {
                    prompt: originalNode.data.prompt,
                    model: originalNode.data.model,
                    resolution: originalNode.data.resolution,
                    aspectRatio: originalNode.data.aspectRatio,
                    duration: originalNode.data.duration,
                    audio: originalNode.data.audio
                });
                break;
            case 'prompt':
                newNode = this.createNode('prompt', newPosition.x, newPosition.y);
                newNode.data.prompt = originalNode.data.prompt;
                newNode.element.querySelector('textarea').value = originalNode.data.prompt;
                newNode.data.aspectRatio = originalNode.data.aspectRatio;
                newNode.element.querySelector('.aspect-ratio-select').value = originalNode.data.aspectRatio;
                const clonedRestoreBtn = newNode.element.querySelector('.aspect-restore-btn');
                if (clonedRestoreBtn) clonedRestoreBtn.style.display = originalNode.data.aspectRatio === 'original' ? 'none' : '';
                if (originalNode.data.model) {
                    newNode.data.model = originalNode.data.model;
                    const modelSelect = newNode.element.querySelector('.model-select');
                    if (modelSelect) {
                        modelSelect.value = originalNode.data.model;
                        modelSelect.dispatchEvent(new Event('change'));
                    }
                }
                if (originalNode.data.resolution) {
                    newNode.data.resolution = originalNode.data.resolution;
                    const resEl = newNode.element.querySelector('.resolution-select');
                    if (resEl) resEl.value = originalNode.data.resolution;
                }
                if (originalNode.data.outputFormat) {
                    newNode.data.outputFormat = originalNode.data.outputFormat;
                    const fmtEl = newNode.element.querySelector('.output-format-select');
                    if (fmtEl) fmtEl.value = originalNode.data.outputFormat;
                }
                if (originalNode.data.quality) {
                    newNode.data.quality = originalNode.data.quality;
                    const qEl = newNode.element.querySelector('.openai-quality-select');
                    if (qEl) qEl.value = originalNode.data.quality;
                }
                if (originalNode.data.complexity != null) {
                    newNode.data.complexity = originalNode.data.complexity;
                    const cEl = newNode.element.querySelector('.openai-complexity-select');
                    if (cEl) cEl.value = originalNode.data.complexity;
                }
                this.updateGenerateButton(newNode);
                break;
            case 'nanobanana3':
                newNode = this.createNode('nanobanana3', newPosition.x, newPosition.y, {
                    nb3Mode: originalNode.data.nb3Mode,
                    nb3Background: originalNode.data.nb3Background,
                    nb3Layers: originalNode.data.nb3Layers,
                    nb3Thinking: originalNode.data.nb3Thinking,
                    nb3StackTarget: originalNode.data.nb3StackTarget,
                    prompt: originalNode.data.prompt,
                    promptEdited: originalNode.data.promptEdited,
                    aspectRatio: originalNode.data.aspectRatio,
                    resolution: originalNode.data.resolution,
                    outputFormat: originalNode.data.outputFormat
                });
                break;
            case 'layer3d':
                newNode = this.createNode('layer3d', newPosition.x, newPosition.y, {
                    spread: originalNode.data.spread,
                    fov: originalNode.data.fov,
                    frameMode: originalNode.data.frameMode,
                    bgColor: originalNode.data.bgColor,
                    sway: originalNode.data.sway,
                    layers: (originalNode.data.layers || []).filter(l => l.kind === 'file').map(l => ({ ...l }))
                });
                break;
            case 'action':
                newNode = this.createNode('action', newPosition.x, newPosition.y);
                newNode.data.action = originalNode.data.action;
                newNode.element.querySelector('.action-select').value = originalNode.data.action;
                this.updateGenerateButton(newNode);
                break;
            // ... other types
        }

        if (newNode) {
            this.uiManager.updateStatus(`Node cloned`, '#27ae60');
        }
    }

    _setupImageTextInput(node, content, initialText = '') {
        // Remove any existing text row
        const existing = content.querySelector('.image-text-row');
        if (existing) existing.remove();

        const row = document.createElement('div');
        row.className = 'image-text-row';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'image-text-input';
        input.placeholder = 'Add text overlay…';
        input.value = initialText || '';
        row.appendChild(input);
        content.appendChild(row);

        if (initialText) this._updateTextOverlay(content, initialText);

        input.addEventListener('input', (e) => {
            node.data.overlayText = e.target.value;
            this._updateTextOverlay(content, e.target.value);
        });
        // Prevent canvas drag when typing
        input.addEventListener('mousedown', (e) => e.stopPropagation());
    }

    _updateTextOverlay(content, text) {
        const wrapper = content.querySelector('.image-wrapper');
        if (!wrapper) return;
        let overlay = wrapper.querySelector('.image-text-preview');
        if (!text?.trim()) {
            if (overlay) overlay.remove();
            return;
        }
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.className = 'image-text-preview';
            wrapper.appendChild(overlay);
        }
        overlay.textContent = text;
    }

    _crc32(buf) {
        let crc = 0xFFFFFFFF;
        for (let i = 0; i < buf.length; i++) {
            crc ^= buf[i];
            for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
        }
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    _makePNGiTXtChunk(keyword, text) {
        const enc = new TextEncoder();
        const kw = enc.encode(keyword);
        const tx = enc.encode(text);
        // iTXt: keyword + \0 + comp_flag(0) + comp_method(0) + lang\0 + translated_kw\0 + text
        const data = new Uint8Array(kw.length + 5 + tx.length);
        data.set(kw, 0);
        // bytes kw.length+0..+4 are already 0 (null, flags, empty lang, empty translated kw)
        data.set(tx, kw.length + 5);
        const type = new Uint8Array([0x69, 0x54, 0x58, 0x74]); // "iTXt"
        const chunk = new Uint8Array(4 + 4 + data.length + 4);
        const view = new DataView(chunk.buffer);
        view.setUint32(0, data.length, false);
        chunk.set(type, 4);
        chunk.set(data, 8);
        const crcInput = new Uint8Array(type.length + data.length);
        crcInput.set(type, 0); crcInput.set(data, 4);
        view.setUint32(8 + data.length, this._crc32(crcInput), false);
        return chunk;
    }

    _embedPNGMetadata(dataUrl, metadata) {
        if (!dataUrl || !dataUrl.startsWith('data:image/png')) return dataUrl;
        const b64 = dataUrl.split(',')[1];
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

        const chunks = [];
        if (metadata.prompt) chunks.push(this._makePNGiTXtChunk('prompt', metadata.prompt));
        if (metadata.model)  chunks.push(this._makePNGiTXtChunk('model',  metadata.model));
        if (!chunks.length) return dataUrl;

        // Insert after IHDR (8 sig + 4 len + 4 type + 13 data + 4 crc = 33 bytes)
        const insertAt = 33;
        const extra = chunks.reduce((s, c) => s + c.length, 0);
        const out = new Uint8Array(bytes.length + extra);
        out.set(bytes.slice(0, insertAt), 0);
        let off = insertAt;
        for (const c of chunks) { out.set(c, off); off += c.length; }
        out.set(bytes.slice(insertAt), off);

        let outBin = '';
        const CHUNK = 65536;
        for (let i = 0; i < out.length; i += CHUNK) {
            outBin += String.fromCharCode.apply(null, out.subarray(i, i + CHUNK));
        }
        return 'data:image/png;base64,' + btoa(outBin);
    }

    _readPNGMetadata(dataUrl) {
        if (!dataUrl || !dataUrl.startsWith('data:image/png')) return {};
        try {
            const b64 = dataUrl.split(',')[1];
            const bin = atob(b64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

            const sig = [137,80,78,71,13,10,26,10];
            if (!sig.every((b, i) => bytes[i] === b)) return {};

            const result = {};
            let pos = 8;
            const dec = new TextDecoder();
            let chunkIdx = 0;
            while (pos + 12 <= bytes.length) {
                const len = ((bytes[pos] << 24) | (bytes[pos+1] << 16) | (bytes[pos+2] << 8) | bytes[pos+3]) >>> 0;
                const type = String.fromCharCode(bytes[pos+4], bytes[pos+5], bytes[pos+6], bytes[pos+7]);
                if (chunkIdx < 6) console.log(`[readPNG] #${chunkIdx} @${pos} type="${type}" len=${len}`);
                chunkIdx++;
                if (type === 'IDAT' || type === 'IEND') break;
                if (type === 'iTXt' && len > 0) {
                    const data = bytes.subarray(pos + 8, pos + 8 + len);
                    const kwEnd = data.indexOf(0);
                    if (kwEnd >= 0) {
                        const keyword = dec.decode(data.subarray(0, kwEnd));
                        const textStart = kwEnd + 5;
                        const text = textStart < data.length ? dec.decode(data.subarray(textStart)) : '';
                        result[keyword] = text;
                    }
                }
                pos += 12 + len;
            }
            if (Object.keys(result).length) console.log('[readPNG] found:', result.prompt?.slice(0,40));
            else console.warn('[readPNG] no iTXt found, stopped at chunk #' + chunkIdx);
            return result;
        } catch (e) {
            console.warn('[readPNG] error:', e);
            return {};
        }
    }

    async downloadImage(data, filename, metadata = {}) {
        // Always re-encode through canvas to guarantee valid PNG bytes.
        // Skipping this when header says image/png is unsafe — server historically
        // returned JPEG bytes with a image/png MIME type (now fixed), so old result
        // nodes may have mismatched headers that corrupt the downloaded file.
        const pngData = await new Promise(resolve => {
            const img = new Image();
            img.onload = () => {
                const c = document.createElement('canvas');
                c.width = img.naturalWidth; c.height = img.naturalHeight;
                c.getContext('2d').drawImage(img, 0, 0);
                resolve(c.toDataURL('image/png'));
            };
            img.src = data;
        });

        let finalData = pngData;
        if (metadata.prompt || metadata.model) {
            try {
                finalData = this._embedPNGMetadata(pngData, metadata);
                console.log('[download] embedded metadata — prompt:', metadata.prompt?.slice(0, 40), '| bytes:', pngData.length, '->', finalData.length);
            } catch (e) {
                console.warn('[download] metadata embed failed:', e);
            }
        } else {
            console.warn('[download] no metadata to embed — prompt:', metadata.prompt, 'model:', metadata.model);
        }

        // Use Blob URL — data URLs can be saved as text in Chrome for large files
        try {
            const b64 = finalData.split(',')[1];
            const bin = atob(b64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
            const link = document.createElement('a');
            link.href = blobUrl;
            link.download = filename.replace(/\.[^.]+$/, '') + '.png';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
        } catch (e) {
            console.warn('[download] blob fallback:', e);
            const link = document.createElement('a');
            link.href = finalData;
            link.download = filename;
            document.body.appendChild(link); link.click(); document.body.removeChild(link);
        }
    }

    updateDrawNodeImage(node) {
        if (node.type !== 'draw' || !node.data.canvas) return;
        node.data.imageData = node.data.canvas.toDataURL('image/png');
        node.data.originalWidth = node.data.canvas.width;
        node.data.originalHeight = node.data.canvas.height;
    }
}
