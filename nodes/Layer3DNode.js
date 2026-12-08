import { NodeBase } from './NodeBase.js';
import { encodeGif } from '../modules/GifEncoder.js';

// 3D Layer Stack node — arranges connected images (e.g. from Nano Banana 3
// Decompose Layers) and/or dropped PNGs in a controllable Three.js 3D stage
// with tight alpha-fitted or full-canvas rounded white frames.

const BG_CYCLE = ['#1a1e24', '#0c0e12', '#323842', '#e8eaee'];
const BG_LABELS = ['Charcoal', 'Black', 'Slate', 'Light'];
const FRAME_CYCLE = ['tight', 'full', 'off'];
const FRAME_LABELS = { tight: 'Frames: Tight', full: 'Frames: Full', off: 'Frames: Off' };

// Single offscreen WebGLRenderer shared by ALL 3D Layers nodes on the canvas so
// having 6, 10, or 30+ nodes still consumes only ONE WebGL context total.
let sharedRenderer = null;
let sharedW = 0, sharedH = 0, sharedDpr = 0;
function getSharedRenderer(THREE) {
    if (!sharedRenderer) {
        sharedRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
        sharedRenderer.outputColorSpace = THREE.SRGBColorSpace;
        sharedW = 0; sharedH = 0; sharedDpr = 0;
        sharedRenderer.domElement.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            sharedRenderer = null;
        }, { once: true });
    }
    return sharedRenderer;
}

let layerSeq = 0;
const newLayer = (partial) => ({
    id: `L3D${Date.now().toString(36)}${(layerSeq++).toString(36)}`,
    kind: 'file', sourceId: null, src: null, name: 'Layer',
    zOffset: 0, x: 0, y: 0, scale: 1, opacity: 1, visible: true, showFrame: true,
    ...partial
});

// Build a rounded-rectangle Path/Shape centered at (0, 0)
function roundedRectPath(THREE, w, h, r, isHole = false) {
    const hw = w / 2, hh = h / 2;
    const rad = Math.min(r, hw * 0.45, hh * 0.45);
    const p = isHole ? new THREE.Path() : new THREE.Shape();
    p.moveTo(-hw + rad, -hh);
    p.lineTo(hw - rad, -hh);
    p.quadraticCurveTo(hw, -hh, hw, -hh + rad);
    p.lineTo(hw, hh - rad);
    p.quadraticCurveTo(hw, hh, hw - rad, hh);
    p.lineTo(-hw + rad, hh);
    p.quadraticCurveTo(-hw, hh, -hw, hh - rad);
    p.lineTo(-hw, -hh + rad);
    p.quadraticCurveTo(-hw, -hh, -hw + rad, -hh);
    return p;
}

// Anti-aliased uniform-width rounded border ribbon (WebGL linewidth is 1px on ANGLE)
function makeRoundedFrameGeometry(THREE, w, h, radius, thickness) {
    const outer = roundedRectPath(THREE, w + thickness, h + thickness, radius + thickness * 0.5, false);
    const innerW = Math.max(0.01, w - thickness);
    const innerH = Math.max(0.01, h - thickness);
    const inner = roundedRectPath(THREE, innerW, innerH, Math.max(0.005, radius - thickness * 0.5), true);
    outer.holes.push(inner);
    return new THREE.ShapeGeometry(outer, 14);
}

// Load an image, compute its tight non-transparent alpha bounds, and produce
// a GPU-friendly canvas (with subtle rounded-corner alpha clip for full frames).
function analyzeLayerImage(src, maxEdge = 1024) {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            const natW = img.naturalWidth || 512;
            const natH = img.naturalHeight || 512;
            const longest = Math.max(natW, natH);
            const k = longest > maxEdge ? maxEdge / longest : 1;
            const w = Math.max(1, Math.round(natW * k));
            const h = Math.max(1, Math.round(natH * k));

            const raw = document.createElement('canvas');
            raw.width = w; raw.height = h;
            const rctx = raw.getContext('2d');
            rctx.drawImage(img, 0, 0, w, h);

            let minX = w, minY = h, maxX = -1, maxY = -1;
            let transparentPx = 0;
            try {
                const d = rctx.getImageData(0, 0, w, h).data;
                const step = Math.max(1, Math.floor(Math.max(w, h) / 256));
                for (let y = 0; y < h; y += step) {
                    for (let x = 0; x < w; x += step) {
                        const a = d[(y * w + x) * 4 + 3];
                        if (a > 18) {
                            if (x < minX) minX = x;
                            if (y < minY) minY = y;
                            if (x > maxX) maxX = x;
                            if (y > maxY) maxY = y;
                        } else {
                            transparentPx++;
                        }
                    }
                }
            } catch {}

            let bounds = { x0: 0, y0: 0, x1: 1, y1: 1, isTight: false };
            if (maxX >= minX && maxY >= minY && transparentPx > 0) {
                const padX = Math.max(4, Math.round(w * 0.015));
                const padY = Math.max(4, Math.round(h * 0.015));
                const x0 = Math.max(0, minX - padX) / w;
                const y0 = Math.max(0, minY - padY) / h;
                const x1 = Math.min(w, maxX + padX) / w;
                const y1 = Math.min(h, maxY + padY) / h;
                const area = (x1 - x0) * (y1 - y0);
                bounds = { x0, y0, x1, y1, isTight: area < 0.72 };
            }

            // Produce a rounded-corner clipped copy for sleek full-canvas cards
            const clipped = document.createElement('canvas');
            clipped.width = w; clipped.height = h;
            const cctx = clipped.getContext('2d');
            const cr = Math.round(Math.min(w, h) * 0.045);
            cctx.beginPath();
            if (cctx.roundRect) cctx.roundRect(0, 0, w, h, cr);
            else cctx.rect(0, 0, w, h);
            cctx.clip();
            cctx.drawImage(raw, 0, 0);

            resolve({ canvas: clipped, rawCanvas: raw, width: natW, height: natH, aspect: natW / natH, bounds });
        };
        img.onerror = () => resolve(null);
        img.src = src;
    });
}

export class Layer3DNode extends NodeBase {
    create(nodeId, x, y, callbacks) {
        const nodeEl = document.createElement('div');
        nodeEl.className = 'node layer3d-node';
        nodeEl.id = nodeId;
        nodeEl.style.left = `${x}px`;
        nodeEl.style.top = `${y}px`;
        nodeEl.style.width = '480px';

        nodeEl.innerHTML = this._buildHTML(nodeId);

        const node = {
            id: nodeId,
            type: 'layer3d',
            element: nodeEl,
            data: {
                connectedImages: [],
                layers: [],
                selectedLayer: null,
                spread: 100,
                fov: 34,
                frameMode: 'tight',
                bgColor: '#1a1e24',
                sway: false,
                animPreset: 'explode',
                animDuration: 3,
                animFps: 15,
                animWidth: 640,
                animRatio: 'auto',
                animLoop: 'pingpong',
                keyframeA: null,
                keyframeB: null,
                imageData: null,
                originalWidth: null,
                originalHeight: null
            },
            position: { x, y }
        };

        const stageEl    = nodeEl.querySelector('.l3d-stage');
        const viewportEl = nodeEl.querySelector('.l3d-viewport');
        const emptyEl    = nodeEl.querySelector('.l3d-empty');
        const layersEl   = nodeEl.querySelector('.l3d-layers');
        const layerCtrls = nodeEl.querySelector('.l3d-layer-controls');
        const fileInput  = nodeEl.querySelector('input[type="file"]');

        const spreadIn   = nodeEl.querySelector('.l3d-spread');
        const fovIn      = nodeEl.querySelector('.l3d-fov');
        const zIn        = nodeEl.querySelector('.l3d-z');
        const xIn        = nodeEl.querySelector('.l3d-x');
        const yIn        = nodeEl.querySelector('.l3d-y');
        const scaleIn    = nodeEl.querySelector('.l3d-scale');
        const opacityIn  = nodeEl.querySelector('.l3d-opacity');
        const swayBtn    = nodeEl.querySelector('.l3d-sway-btn');
        const frameBtn   = nodeEl.querySelector('.l3d-frame-btn');
        const bgBtn      = nodeEl.querySelector('.l3d-bg-btn');

        const selected = () => node.data.layers.find(l => l.id === node.data.selectedLayer) || null;
        const imageCache = new Map();
        const meshMap    = new Map();

        let THREE = null, renderer = null, scene = null, camera = null, controls = null;
        let displayCanvas = null, displayCtx = null;
        let rootGroup = null, raycaster = null, animId = null, resizeObs = null;
        let disposed = false, swayStart = performance.now(), swayBasePos = null;
        let previewPlaying = false, previewStart = 0, previewSaved = null, exportingGif = false;
        let dragging = false, lastActive = 0, rafRunning = false, initPromise = null;
        let sceneAspect = 16 / 9, framedOnce = false;

        const syncLayerTransforms = (spreadPct = node.data.spread ?? 100, hideSelection = false) => {
            const count = node.data.layers.length;
            const H = 2.0, W = H * sceneAspect;
            const baseStep = 0.52 * (spreadPct / 100);
            const borderColor = node.data.bgColor === '#e8eaee' ? 0x22262e : 0xf2f4f8;
            node.data.layers.forEach((layer, idx) => {
                const entry = meshMap.get(layer.id);
                if (!entry) return;
                const zPos = (idx - (count - 1) / 2) * baseStep + ((layer.zOffset || 0) / 100) * 1.4;
                entry.group.visible = layer.visible !== false;
                entry.group.position.set(((layer.x || 0) / 100) * W * 0.6, ((layer.y || 0) / 100) * H * 0.6, zPos);
                entry.group.scale.set(layer.scale ?? 1, layer.scale ?? 1, 1);
                entry.planeMesh.material.opacity = layer.opacity ?? 1;
                if (entry.frameMesh) {
                    const show = node.data.frameMode !== 'off' && layer.showFrame !== false;
                    entry.frameMesh.visible = show;
                    const isSel = !hideSelection && layer.id === node.data.selectedLayer;
                    entry.frameMesh.material.color.setHex(isSel ? 0xff4500 : borderColor);
                    entry.frameMesh.material.opacity = isSel ? 1 : 0.88 * (layer.opacity ?? 1);
                }
            });
        };

        const renderSortedFrame = ({ targetCtx = null, targetW = null, targetH = null, dpr = null } = {}) => {
            if (!THREE || !scene || !camera || disposed) return;
            const r = getSharedRenderer(THREE);
            renderer = r;
            const cssW = Math.max(64, Math.round(targetW || viewportEl.clientWidth || 452));
            const cssH = Math.max(64, Math.round(targetH || viewportEl.clientHeight || 282));
            const ratio = dpr ?? Math.min(window.devicePixelRatio || 1, 1.5);

            if (sharedW !== cssW || sharedH !== cssH || sharedDpr !== ratio) {
                r.setPixelRatio(ratio);
                r.setSize(cssW, cssH, false);
                sharedW = cssW; sharedH = cssH; sharedDpr = ratio;
            }
            if (Math.abs(camera.aspect - cssW / cssH) > 0.001) {
                camera.aspect = cssW / cssH;
                camera.updateProjectionMatrix();
            }
            r.setClearColor(node.data.bgColor || '#1a1e24', 1);

            const tmpDir = new THREE.Vector3();
            const tmpPos = new THREE.Vector3();
            camera.getWorldDirection(tmpDir);
            const items = [];
            for (const entry of meshMap.values()) {
                if (!entry.group.visible) continue;
                entry.group.getWorldPosition(tmpPos);
                items.push({ entry, depth: tmpPos.dot(tmpDir) });
            }
            items.sort((a, b) => b.depth - a.depth);
            items.forEach(({ entry }, idx) => {
                entry.planeMesh.renderOrder = idx * 2;
                if (entry.frameMesh) entry.frameMesh.renderOrder = idx * 2 + 1;
            });
            r.render(scene, camera);

            if (targetCtx) {
                targetCtx.drawImage(r.domElement, 0, 0, cssW, cssH);
            } else if (displayCanvas && displayCtx) {
                const pw = Math.round(cssW * ratio);
                const ph = Math.round(cssH * ratio);
                if (displayCanvas.width !== pw || displayCanvas.height !== ph) {
                    displayCanvas.width = pw;
                    displayCanvas.height = ph;
                }
                displayCtx.drawImage(r.domElement, 0, 0, pw, ph);
            }
        };

        const tick = () => {
            if (disposed || exportingGif) { rafRunning = false; animId = null; return; }
            if (previewPlaying) {
                const durMs = Math.max(1000, (node.data.animDuration || 3) * 1000);
                const u = ((performance.now() - previewStart) % durMs) / durMs;
                applyAnimPose(u, node.data.animPreset || 'explode', {
                    baseCam: previewSaved,
                    hideSelection: true
                });
            } else if (node.data.sway && swayBasePos && camera && controls) {
                const t = (performance.now() - swayStart) * 0.0011;
                const angle = Math.sin(t) * 0.34;
                const elev = Math.sin(t * 0.65) * 0.16;
                const cos = Math.cos(angle), sin = Math.sin(angle);
                camera.position.set(
                    swayBasePos.x * cos - swayBasePos.z * sin,
                    swayBasePos.y + elev,
                    swayBasePos.x * sin + swayBasePos.z * cos
                );
                camera.lookAt(controls.target);
            } else if (controls) {
                controls.update();
            }
            renderSortedFrame();
            const keepGoing = previewPlaying || node.data.sway || dragging || (performance.now() - lastActive < 600);
            if (keepGoing) {
                animId = requestAnimationFrame(tick);
            } else {
                rafRunning = false;
                animId = null;
            }
        };

        const scheduleRender = () => {
            if (disposed || !scene || !camera) return;
            lastActive = performance.now();
            if (!rafRunning) {
                rafRunning = true;
                animId = requestAnimationFrame(tick);
            }
        };

        const computeFitDist = (fovDeg, spreadPct) => {
            const H = 2.0, W = H * sceneAspect;
            const aspect = camera?.aspect || 1.6;
            const fovRad = THREE.MathUtils.degToRad(Math.max(10, fovDeg || 34));
            const halfTan = Math.tan(fovRad / 2);
            const distH = (H * 0.62) / halfTan;
            const distW = (W * 0.62) / (halfTan * aspect);
            const span = Math.max(0.5, (node.data.layers.length - 1) * 0.52 * ((spreadPct ?? 100) / 100));
            return Math.max(distH, distW) + span * 0.65;
        };

        const applyAnimPose = (u, preset, { baseCam = null, hideSelection = false } = {}) => {
            if (!camera || !controls || !THREE) return;
            const spread0 = baseCam?.spread ?? (node.data.spread ?? 100);
            const fov0 = baseCam?.fov ?? (node.data.fov ?? 34);
            const dist = computeFitDist(fov0, spread0);
            const bPos = baseCam?.pos
                ? new THREE.Vector3(baseCam.pos[0], baseCam.pos[1], baseCam.pos[2])
                : new THREE.Vector3(-dist * 0.68, dist * 0.14, dist * 0.78);
            const bTarget = baseCam?.target
                ? new THREE.Vector3(baseCam.target[0], baseCam.target[1], baseCam.target[2])
                : new THREE.Vector3(0, 0, 0);

            const ease = (t) => 0.5 - 0.5 * Math.cos(Math.PI * t);
            const ping = (t) => 0.5 - 0.5 * Math.cos(2 * Math.PI * t);
            const lerp = (a, b, t) => a + (b - a) * t;

            let curSpread = spread0;
            let curFov = fov0;
            camera.up.set(0, 1, 0);

            if (preset === 'explode') {
                const p = ping(u);
                curSpread = spread0 * p;
                const flatDist = computeFitDist(fov0, 0);
                camera.position.set(
                    lerp(0, -dist * 0.68, p),
                    lerp(0, dist * 0.14, p),
                    lerp(flatDist, dist * 0.78, p)
                );
                controls.target.set(0, 0, 0);
            } else if (preset === 'zoomin') {
                // Dolly straight in along the user's CURRENT camera direction (respects Front, 3/4, or custom angle)
                const p = ping(u);
                const offset = bPos.clone().sub(bTarget);
                const scaleDist = lerp(1.0, 0.58, p);
                camera.position.copy(bTarget).addScaledVector(offset, scaleDist);
                controls.target.copy(bTarget);
            } else if (preset === 'pan') {
                // Smooth horizontal parallax pan relative to the user's CURRENT camera orientation
                const s = Math.sin(2 * Math.PI * u);
                const forward = bTarget.clone().sub(bPos).normalize();
                const right = new THREE.Vector3().crossVectors(forward, camera.up);
                if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
                else right.normalize();
                const panAmt = Math.max(0.6, bPos.distanceTo(bTarget) * 0.16);
                camera.position.copy(bPos).addScaledVector(right, s * panAmt);
                controls.target.copy(bTarget).addScaledVector(right, s * panAmt * 0.35);
            } else if (preset === 'orbit') {
                // Seamless 360° orbit starting from the user's CURRENT camera angle & distance
                const angle = 2 * Math.PI * u;
                const off = bPos.clone().sub(bTarget);
                const cos = Math.cos(angle), sin = Math.sin(angle);
                camera.position.set(
                    bTarget.x + off.x * cos - off.z * sin,
                    bTarget.y + off.y,
                    bTarget.z + off.x * sin + off.z * cos
                );
                controls.target.copy(bTarget);
            } else if (preset === 'ab') {
                const kfA = node.data.keyframeA || { pos: [0, 0, computeFitDist(fov0, 0)], target: [0, 0, 0], fov: fov0, spread: 0 };
                const kfB = node.data.keyframeB || { pos: [bPos.x, bPos.y, bPos.z], target: [bTarget.x, bTarget.y, bTarget.z], fov: fov0, spread: spread0 };
                const p = node.data.animLoop === 'forward' ? ease(u) : ping(u);
                camera.position.set(lerp(kfA.pos[0], kfB.pos[0], p), lerp(kfA.pos[1], kfB.pos[1], p), lerp(kfA.pos[2], kfB.pos[2], p));
                controls.target.set(lerp(kfA.target[0], kfB.target[0], p), lerp(kfA.target[1], kfB.target[1], p), lerp(kfA.target[2], kfB.target[2], p));
                curFov = lerp(kfA.fov ?? fov0, kfB.fov ?? fov0, p);
                curSpread = lerp(kfA.spread ?? spread0, kfB.spread ?? spread0, p);
            } else {
                // Parallax sway around the user's CURRENT camera position
                const a = Math.sin(2 * Math.PI * u) * 0.32;
                const elev = Math.sin(4 * Math.PI * u) * 0.10;
                const off = bPos.clone().sub(bTarget);
                const cos = Math.cos(a), sin = Math.sin(a);
                camera.position.set(
                    bTarget.x + off.x * cos - off.z * sin,
                    bTarget.y + off.y + elev,
                    bTarget.z + off.x * sin + off.z * cos
                );
                controls.target.copy(bTarget);
            }

            if (Math.abs(camera.fov - curFov) > 0.01) {
                camera.fov = curFov;
                camera.updateProjectionMatrix();
            }
            camera.lookAt(controls.target);
            syncLayerTransforms(curSpread, hideSelection);
        };

        const capture = () => {
            if (!scene || !camera || !displayCanvas || disposed) return;
            renderSortedFrame();
            try {
                node.data.imageData = displayCanvas.toDataURL('image/png');
                node.data.originalWidth = displayCanvas.width;
                node.data.originalHeight = displayCanvas.height;
            } catch {}
        };

        const setView = (view) => {
            if (!camera || !controls || !THREE) return;
            if (previewPlaying) stopPreview(false);
            node.data.sway = false;
            swayBtn.classList.remove('active');
            camera.up.set(0, 1, 0);
            const dist = computeFitDist(camera.fov, node.data.spread ?? 100);
            if (view === 'front') camera.position.set(0, 0, dist);
            else if (view === 'side') camera.position.set(-dist * 1.05, 0.15, 0);
            else if (view === 'top') camera.position.set(0, dist * 1.15, 0.01);
            else camera.position.set(-dist * 0.68, dist * 0.14, dist * 0.78);
            controls.target.set(0, 0, 0);
            controls.update();
            nodeEl.querySelectorAll('.l3d-view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
            capture();
        };

        const initThree = () => {
            if (scene || disposed) return Promise.resolve();
            if (initPromise) return initPromise;
            initPromise = (async () => {
            try {
                THREE = await import('three');
                const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
                if (disposed) return;

                renderer = getSharedRenderer(THREE);
                const W = Math.max(260, viewportEl.clientWidth || 452);
                const H = Math.max(200, viewportEl.clientHeight || 282);

                displayCanvas = document.createElement('canvas');
                displayCanvas.className = 'l3d-canvas';
                displayCtx = displayCanvas.getContext('2d');
                viewportEl.innerHTML = '';
                viewportEl.appendChild(displayCanvas);

                scene = new THREE.Scene();
                rootGroup = new THREE.Group();
                scene.add(rootGroup);

                camera = new THREE.PerspectiveCamera(node.data.fov || 34, W / H, 0.05, 200);
                controls = new OrbitControls(camera, displayCanvas);
                controls.enableDamping = true;
                controls.dampingFactor = 0.07;
                raycaster = new THREE.Raycaster();

                let downPos = null;
                displayCanvas.addEventListener('wheel', (e) => { e.stopPropagation(); scheduleRender(); }, { passive: false });
                displayCanvas.addEventListener('pointerdown', (e) => {
                    e.stopPropagation();
                    downPos = { x: e.clientX, y: e.clientY };
                    if (node.data.sway) {
                        node.data.sway = false;
                        swayBtn.classList.remove('active');
                    }
                    if (previewPlaying) stopPreview(false);
                    scheduleRender();
                });
                displayCanvas.addEventListener('pointerup', (e) => {
                    if (!downPos || e.button !== 0) return;
                    const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
                    downPos = null;
                    if (moved > 5 || !raycaster || !camera) return;
                    const rect = displayCanvas.getBoundingClientRect();
                    const ndc = new THREE.Vector2(
                        ((e.clientX - rect.left) / rect.width) * 2 - 1,
                        -((e.clientY - rect.top) / rect.height) * 2 + 1
                    );
                    raycaster.setFromCamera(ndc, camera);
                    const pickables = [...meshMap.values()].filter(m => m.group.visible).map(m => m.planeMesh);
                    const hits = raycaster.intersectObjects(pickables, false);
                    if (hits.length) {
                        const hitId = hits[0].object.userData.layerId;
                        if (hitId) { node.data.selectedLayer = hitId; renderList(); updateSceneMeshes(); }
                    }
                });
                controls.addEventListener('start', () => { dragging = true; scheduleRender(); });
                controls.addEventListener('change', () => { scheduleRender(); });
                controls.addEventListener('end', () => { dragging = false; scheduleRender(); capture(); });

                resizeObs = new ResizeObserver(() => {
                    if (!camera || disposed) return;
                    applyViewportAspect();
                });
                resizeObs.observe(stageEl);

                setView('iso');
            } catch (err) {
                initPromise = null;
                emptyEl.textContent = `Three.js unavailable: ${err.message}`;
                emptyEl.style.display = 'flex';
            }
            })();
            return initPromise;
        };
        const srcOf = (layer) => {
            if (layer.kind === 'node') {
                const n = (node.data.connectedImages || []).find(x => x.id === layer.sourceId);
                return n?.data?.imageData || null;
            }
            return layer.src || null;
        };

        const syncInputLayers = () => {
            const inputs = node.data.connectedImages || [];
            const ids = new Set(inputs.map(n => n.id));
            node.data.layers = node.data.layers.filter(l => l.kind !== 'node' || ids.has(l.sourceId));
            inputs.forEach((n, idx) => {
                if (!node.data.layers.some(l => l.kind === 'node' && l.sourceId === n.id)) {
                    node.data.layers.push(newLayer({ kind: 'node', sourceId: n.id, name: `Layer ${idx + 1}` }));
                }
            });
            if (node.data.selectedLayer && !node.data.layers.some(l => l.id === node.data.selectedLayer)) {
                node.data.selectedLayer = node.data.layers.at(-1)?.id || null;
            } else if (!node.data.selectedLayer && node.data.layers.length) {
                node.data.selectedLayer = node.data.layers.at(-1).id;
            }
        };

        const disposeMeshEntry = (entry) => {
            if (!entry) return;
            rootGroup?.remove(entry.group);
            entry.planeMesh?.geometry?.dispose();
            entry.planeMesh?.material?.dispose();
            entry.frameMesh?.geometry?.dispose();
            entry.frameMesh?.material?.dispose();
            entry.texture?.dispose();
        };

        const createLayerMesh = (layer, src, info, W, H, frameMode, useTight, borderColor, frameKey) => {
            const group = new THREE.Group();
            const texCanvas = (frameMode !== 'off' && !useTight) ? info.canvas : info.rawCanvas;
            const texture = new THREE.CanvasTexture(texCanvas);
            texture.colorSpace = THREE.SRGBColorSpace;
            texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy?.() || 1);
            texture.needsUpdate = true;

            const planeMesh = new THREE.Mesh(
                new THREE.PlaneGeometry(W, H),
                new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: layer.opacity ?? 1, side: THREE.DoubleSide, depthWrite: false })
            );
            planeMesh.userData.layerId = layer.id;
            group.add(planeMesh);

            let frameMesh = null;
            if (frameMode !== 'off') {
                const b = useTight ? info.bounds : { x0: 0, y0: 0, x1: 1, y1: 1 };
                const fw = Math.max(0.08, (b.x1 - b.x0) * W);
                const fh = Math.max(0.08, (b.y1 - b.y0) * H);
                const cx = ((b.x0 + b.x1) / 2 - 0.5) * W;
                const cy = (0.5 - (b.y0 + b.y1) / 2) * H;
                const radius = Math.min(0.11, Math.min(fw, fh) * 0.14);
                frameMesh = new THREE.Mesh(
                    makeRoundedFrameGeometry(THREE, fw, fh, radius, 0.014),
                    new THREE.MeshBasicMaterial({ color: borderColor, side: THREE.DoubleSide, transparent: true, opacity: 0.92, depthWrite: false })
                );
                frameMesh.position.set(cx, cy, 0.002);
                group.add(frameMesh);
            }

            rootGroup.add(group);
            return { group, planeMesh, frameMesh, texture, src, frameKey };
        };

        const updateSceneMeshes = async () => {
            emptyEl.style.display = node.data.layers.length ? 'none' : 'flex';
            if (!node.data.layers.length) {
                for (const [id, entry] of meshMap) { disposeMeshEntry(entry); meshMap.delete(id); }
                return;
            }
            await initThree();
            if (!THREE || !rootGroup || disposed) return;

            const activeIds = new Set(node.data.layers.map(l => l.id));
            for (const [id, entry] of meshMap) {
                if (!activeIds.has(id)) { disposeMeshEntry(entry); meshMap.delete(id); }
            }

            const analyzed = [];
            for (const layer of node.data.layers) {
                const src = srcOf(layer);
                if (!src) { analyzed.push({ layer, src: null, info: null }); continue; }
                let info = imageCache.get(src);
                if (!info) {
                    info = await analyzeLayerImage(src, 768);
                    if (info) imageCache.set(src, info);
                }
                analyzed.push({ layer, src, info });
            }
            const firstInfo = analyzed.find(a => a.info)?.info;
            if (firstInfo) sceneAspect = Math.max(0.35, Math.min(3.2, firstInfo.aspect));

            const H = 2.0, W = H * sceneAspect;
            const count = node.data.layers.length;
            const baseStep = 0.52 * ((node.data.spread ?? 100) / 100);
            const frameMode = node.data.frameMode || 'tight';
            const borderColor = node.data.bgColor === '#e8eaee' ? 0x22262e : 0xf2f4f8;

            let renderedAny = false;
            analyzed.forEach(({ layer, src, info }, idx) => {
                let entry = meshMap.get(layer.id);
                if (!info) { if (entry) entry.group.visible = false; return; }
                renderedAny = true;
                const effectiveFrameMode = (frameMode !== 'off' && layer.showFrame !== false) ? frameMode : 'off';
                const useTight = effectiveFrameMode === 'tight' && info.bounds.isTight;
                const frameKey = `${effectiveFrameMode}:${useTight ? 'T' : 'F'}:${W.toFixed(3)}:${info.bounds.x0.toFixed(3)}:${info.bounds.y0.toFixed(3)}:${info.bounds.x1.toFixed(3)}:${info.bounds.y1.toFixed(3)}`;

                if (!entry || entry.src !== src || entry.frameKey !== frameKey) {
                    if (entry) disposeMeshEntry(entry);
                    entry = createLayerMesh(layer, src, info, W, H, effectiveFrameMode, useTight, borderColor, frameKey);
                    meshMap.set(layer.id, entry);
                }

                const zPos = (idx - (count - 1) / 2) * baseStep + ((layer.zOffset || 0) / 100) * 1.4;
                entry.group.visible = layer.visible !== false;
                entry.group.position.set(((layer.x || 0) / 100) * W * 0.6, ((layer.y || 0) / 100) * H * 0.6, zPos);
                entry.group.scale.set(layer.scale ?? 1, layer.scale ?? 1, 1);
                entry.planeMesh.material.opacity = layer.opacity ?? 1;
                if (entry.frameMesh) {
                    const isSel = layer.id === node.data.selectedLayer;
                    entry.frameMesh.visible = effectiveFrameMode !== 'off';
                    entry.frameMesh.material.color.setHex(isSel ? 0xff4500 : borderColor);
                    entry.frameMesh.material.opacity = isSel ? 1 : 0.88 * (layer.opacity ?? 1);
                }
            });

            if (renderedAny && !framedOnce) {
                framedOnce = true;
                setView('iso');
            } else {
                capture();
            }
        };
        const fmtLayerCtrls = () => {
            const l = selected();
            layerCtrls.classList.toggle('disabled', !l);
            if (!l) return;
            zIn.value = Math.round(l.zOffset || 0);
            xIn.value = Math.round(l.x || 0);
            yIn.value = Math.round(l.y || 0);
            scaleIn.value = Math.round((l.scale ?? 1) * 100);
            opacityIn.value = Math.round((l.opacity ?? 1) * 100);
            nodeEl.querySelector('.l3d-z-val').textContent = `${zIn.value}`;
            nodeEl.querySelector('.l3d-x-val').textContent = `${xIn.value}`;
            nodeEl.querySelector('.l3d-y-val').textContent = `${yIn.value}`;
            nodeEl.querySelector('.l3d-scale-val').textContent = `${scaleIn.value}%`;
            nodeEl.querySelector('.l3d-opacity-val').textContent = `${opacityIn.value}%`;
        };

        const renderList = () => {
            layersEl.innerHTML = '';
            if (!node.data.layers.length) {
                layersEl.innerHTML = '<div class="comp-layers-empty">No layers — connect images or click Add PNG</div>';
                fmtLayerCtrls();
                return;
            }
            [...node.data.layers].reverse().forEach(l => {
                const row = document.createElement('div');
                row.className = 'comp-layer' + (l.id === node.data.selectedLayer ? ' selected' : '') + (l.visible === false ? ' hidden' : '');
                const frameOn = node.data.frameMode !== 'off' && l.showFrame !== false;
                row.innerHTML = `
                    <button class="icon-btn comp-layer-vis" title="Show / hide layer"><svg class="icon"><use href="#${l.visible === false ? 'i-x' : 'i-image'}"/></svg></button>
                    <span class="comp-layer-name">${l.name}</span>
                    <span class="comp-layer-kind">${l.kind === 'node' ? 'input' : 'file'}</span>
                    <button class="icon-btn l3d-layer-frame${frameOn ? '' : ' frame-off'}" title="${frameOn ? 'Hide white frame on this layer' : 'Show white frame on this layer'}"><svg class="icon"><use href="#i-frame"/></svg></button>
                    <button class="icon-btn comp-layer-up" title="Bring closer (front)"><svg class="icon"><use href="#i-chevron-down"/></svg></button>
                    <button class="icon-btn comp-layer-del" title="Remove layer"${l.kind === 'node' ? ' style="visibility:hidden"' : ''}><svg class="icon"><use href="#i-trash"/></svg></button>
                `;
                row.addEventListener('click', (e) => {
                    if (e.target.closest('button')) return;
                    node.data.selectedLayer = l.id;
                    renderList(); updateSceneMeshes();
                });
                row.querySelector('.comp-layer-vis').addEventListener('click', (e) => {
                    e.stopPropagation(); l.visible = l.visible === false; renderList(); updateSceneMeshes();
                });
                row.querySelector('.l3d-layer-frame').addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (node.data.frameMode === 'off') {
                        node.data.frameMode = lastFrameMode;
                        node.data.layers.forEach(x => { x.showFrame = false; });
                        l.showFrame = true;
                        syncFrameUI();
                    } else {
                        l.showFrame = l.showFrame === false;
                    }
                    renderList(); updateSceneMeshes();
                });
                row.querySelector('.comp-layer-up').addEventListener('click', (e) => {
                    e.stopPropagation();
                    const i = node.data.layers.indexOf(l);
                    if (i < node.data.layers.length - 1) {
                        node.data.layers.splice(i, 1); node.data.layers.splice(i + 1, 0, l);
                        renderList(); updateSceneMeshes();
                    }
                });
                row.querySelector('.comp-layer-del').addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (l.kind === 'node') return;
                    node.data.layers = node.data.layers.filter(x => x.id !== l.id);
                    if (node.data.selectedLayer === l.id) node.data.selectedLayer = node.data.layers.at(-1)?.id || null;
                    renderList(); updateSceneMeshes();
                });
                layersEl.appendChild(row);
            });
            fmtLayerCtrls();
        };

        const addFiles = (files) => {
            for (const f of files || []) {
                if (!f.type.startsWith('image/')) continue;
                const reader = new FileReader();
                reader.onload = (ev) => {
                    const layer = newLayer({ kind: 'file', src: ev.target.result, name: f.name.replace(/\.[^.]+$/, '') });
                    node.data.layers.push(layer);
                    node.data.selectedLayer = layer.id;
                    renderList(); updateSceneMeshes();
                };
                reader.readAsDataURL(f);
            }
        };

        nodeEl.querySelector('.l3d-add-btn').addEventListener('click', (e) => { e.stopPropagation(); fileInput.click(); });
        fileInput.addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
        stageEl.addEventListener('dragover', (e) => { e.preventDefault(); stageEl.classList.add('drag-over'); });
        stageEl.addEventListener('dragleave', () => stageEl.classList.remove('drag-over'));
        stageEl.addEventListener('drop', (e) => {
            e.preventDefault(); e.stopPropagation(); stageEl.classList.remove('drag-over');
            addFiles(e.dataTransfer.files);
        });

        nodeEl.querySelectorAll('.l3d-view-btn').forEach(btn => {
            btn.addEventListener('click', (e) => { e.stopPropagation(); setView(btn.dataset.view); });
        });

        swayBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            node.data.sway = !node.data.sway;
            swayBtn.classList.toggle('active', node.data.sway);
            if (node.data.sway && camera) {
                swayBasePos = camera.position.clone();
                swayStart = performance.now();
                scheduleRender();
            }
        });

        let lastFrameMode = 'tight';
        const framesChk = nodeEl.querySelector('.l3d-frames-check');
        const syncFrameUI = () => {
            const mode = node.data.frameMode || 'tight';
            if (mode !== 'off') lastFrameMode = mode;
            frameBtn.textContent = FRAME_LABELS[mode];
            frameBtn.classList.toggle('active', mode === 'off');
            if (framesChk) framesChk.checked = mode !== 'off';
        };

        frameBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const idx = (FRAME_CYCLE.indexOf(node.data.frameMode || 'tight') + 1) % FRAME_CYCLE.length;
            node.data.frameMode = FRAME_CYCLE[idx];
            syncFrameUI();
            renderList();
            updateSceneMeshes();
        });

        framesChk?.addEventListener('change', (e) => {
            node.data.frameMode = e.target.checked ? lastFrameMode : 'off';
            syncFrameUI();
            renderList();
            updateSceneMeshes();
        });
        nodeEl.querySelector('.l3d-frames-toggle')?.addEventListener('pointerdown', (e) => e.stopPropagation());

        bgBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const idx = (BG_CYCLE.indexOf(node.data.bgColor || '#1a1e24') + 1) % BG_CYCLE.length;
            node.data.bgColor = BG_CYCLE[idx];
            bgBtn.title = `Background: ${BG_LABELS[idx]}`;
            stageEl.style.background = node.data.bgColor;
            if (renderer) renderer.setClearColor(node.data.bgColor, 1);
            updateSceneMeshes();
        });

        const sp = (e) => e.stopPropagation();
        layersEl.addEventListener('wheel', sp);
        spreadIn.addEventListener('pointerdown', sp);
        spreadIn.addEventListener('input', (e) => {
            node.data.spread = +e.target.value;
            nodeEl.querySelector('.l3d-spread-val').textContent = `${node.data.spread}%`;
            updateSceneMeshes();
        });
        fovIn.addEventListener('pointerdown', sp);
        fovIn.addEventListener('input', (e) => {
            node.data.fov = +e.target.value;
            nodeEl.querySelector('.l3d-fov-val').textContent = `${node.data.fov}°`;
            if (camera) { camera.fov = node.data.fov; camera.updateProjectionMatrix(); capture(); }
        });

        const bindLayerSlider = (input, apply) => {
            input.addEventListener('pointerdown', sp);
            input.addEventListener('input', (e) => {
                const l = selected(); if (!l) return;
                apply(l, +e.target.value);
                fmtLayerCtrls(); updateSceneMeshes();
            });
        };
        bindLayerSlider(zIn,       (l, v) => { l.zOffset = v; });
        bindLayerSlider(xIn,       (l, v) => { l.x = v; });
        bindLayerSlider(yIn,       (l, v) => { l.y = v; });
        bindLayerSlider(scaleIn,   (l, v) => { l.scale = v / 100; });
        bindLayerSlider(opacityIn, (l, v) => { l.opacity = v / 100; });

        const refreshAll = async () => { syncInputLayers(); renderList(); await updateSceneMeshes(); };
        nodeEl.querySelector('.l3d-refresh-btn').addEventListener('click', (e) => { e.stopPropagation(); refreshAll(); });
        node.updateModeLabel = () => { refreshAll(); };
        node.refresh = () => refreshAll();

        // ── Camera Animation Preview & GIF Export ─────────────────────
        const animSel    = nodeEl.querySelector('.l3d-anim-select');
        const previewBtn = nodeEl.querySelector('.l3d-preview-btn');
        const kfRow      = nodeEl.querySelector('.l3d-kf-row');
        const setABtn    = nodeEl.querySelector('.l3d-set-a');
        const setBBtn    = nodeEl.querySelector('.l3d-set-b');
        const loopSel    = nodeEl.querySelector('.l3d-loop-select');
        const durSel     = nodeEl.querySelector('.l3d-dur-select');
        const fpsSel     = nodeEl.querySelector('.l3d-fps-select');
        const widthSel   = nodeEl.querySelector('.l3d-width-select');
        const ratioSel   = nodeEl.querySelector('.l3d-ratio-select');
        const exportBtn  = nodeEl.querySelector('.l3d-export-gif-btn');

        const parseAnimRatio = (val) => {
            if (!val || val === 'auto') return null;
            const [a, b] = String(val).split(':').map(Number);
            return (a > 0 && b > 0) ? a / b : null;
        };

        const computeExportDims = () => {
            const longest = Math.max(240, Math.min(960, Number(node.data.animWidth) || 640));
            const fixed = parseAnimRatio(node.data.animRatio);
            const stW = stageEl.clientWidth || 452;
            const stH = stageEl.clientHeight || 282;
            const aspect = fixed || (stW / stH);
            if (aspect >= 1) {
                return { outW: longest, outH: Math.max(120, Math.round(longest / aspect / 2) * 2) };
            }
            return { outW: Math.max(120, Math.round(longest * aspect / 2) * 2), outH: longest };
        };

        const syncExportLabel = () => {
            if (exportingGif) return;
            const { outW, outH } = computeExportDims();
            exportBtn.textContent = `Export GIF (${outW}×${outH})`;
        };

        const applyViewportAspect = () => {
            const fixed = parseAnimRatio(node.data.animRatio);
            if (!fixed) {
                viewportEl.style.width = '100%';
                viewportEl.style.height = '100%';
                viewportEl.classList.remove('cropped');
            } else {
                const stW = stageEl.clientWidth || 452;
                const stH = stageEl.clientHeight || 282;
                let vpW, vpH;
                if (stW / stH > fixed) {
                    vpH = stH;
                    vpW = Math.max(80, Math.round(stH * fixed));
                } else {
                    vpW = stW;
                    vpH = Math.max(80, Math.round(stW / fixed));
                }
                viewportEl.style.width = `${vpW}px`;
                viewportEl.style.height = `${vpH}px`;
                viewportEl.classList.add('cropped');
            }
            syncExportLabel();
            if (scene && camera) renderSortedFrame();
        };

        const saveCameraState = () => camera && controls ? ({
            pos: [camera.position.x, camera.position.y, camera.position.z],
            target: [controls.target.x, controls.target.y, controls.target.z],
            fov: camera.fov,
            spread: node.data.spread ?? 100
        }) : null;

        const restoreCameraState = (st) => {
            if (!st || !camera || !controls) return;
            camera.position.set(st.pos[0], st.pos[1], st.pos[2]);
            controls.target.set(st.target[0], st.target[1], st.target[2]);
            camera.fov = st.fov;
            camera.updateProjectionMatrix();
            controls.update();
            syncLayerTransforms(st.spread, false);
            renderSortedFrame();
        };

        const syncKfUI = () => {
            const isAB = (node.data.animPreset || 'explode') === 'ab';
            kfRow.style.display = isAB ? '' : 'none';
            setABtn.classList.toggle('set', !!node.data.keyframeA);
            setABtn.textContent = node.data.keyframeA ? 'A ✓' : 'Set A';
            setBBtn.classList.toggle('set', !!node.data.keyframeB);
            setBBtn.textContent = node.data.keyframeB ? 'B ✓' : 'Set B';
        };

        const stopPreview = (restore = true) => {
            previewPlaying = false;
            previewBtn.classList.remove('active');
            previewBtn.textContent = '▶ Preview';
            if (restore && previewSaved) restoreCameraState(previewSaved);
            previewSaved = null;
        };

        animSel.addEventListener('change', (e) => { node.data.animPreset = e.target.value; syncKfUI(); });
        loopSel.addEventListener('change', (e) => { node.data.animLoop = e.target.value; });
        durSel.addEventListener('change',  (e) => { node.data.animDuration = +e.target.value || 3; });
        fpsSel.addEventListener('change',  (e) => { node.data.animFps = +e.target.value || 15; });
        widthSel.addEventListener('change',(e) => { node.data.animWidth = +e.target.value || 640; syncExportLabel(); });
        ratioSel.addEventListener('change',(e) => { node.data.animRatio = e.target.value || 'auto'; applyViewportAspect(); });

        setABtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (previewPlaying) stopPreview(false);
            const st = saveCameraState();
            if (st) { node.data.keyframeA = st; syncKfUI(); }
        });
        setBBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (previewPlaying) stopPreview(false);
            const st = saveCameraState();
            if (st) { node.data.keyframeB = st; syncKfUI(); }
        });

        previewBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (previewPlaying) { stopPreview(true); return; }
            if (!node.data.layers.length) return;
            await initThree();
            if (!camera) return;
            node.data.sway = false;
            swayBtn.classList.remove('active');
            previewSaved = saveCameraState();
            previewStart = performance.now();
            previewPlaying = true;
            previewBtn.classList.add('active');
            previewBtn.textContent = '■ Stop';
            scheduleRender();
        });

        exportBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (exportingGif) return;
            if (!node.data.layers.length) {
                alert('Connect or drop at least one layer image first.');
                return;
            }
            await initThree();
            await updateSceneMeshes();
            if (!scene || !camera || !controls) return;

            if (previewPlaying) stopPreview(true);
            node.data.sway = false;
            swayBtn.classList.remove('active');

            exportingGif = true;
            const origText = exportBtn.textContent;
            exportBtn.disabled = true;

            const savedState = saveCameraState();

            try {
                const preset = node.data.animPreset || 'explode';
                const dur = Math.max(1, Math.min(8, Number(node.data.animDuration) || 3));
                const fps = Math.max(8, Math.min(24, Number(node.data.animFps) || 15));
                const totalFrames = Math.max(6, Math.round(dur * fps));
                const { outW, outH } = computeExportDims();

                const capCanvas = document.createElement('canvas');
                capCanvas.width = outW;
                capCanvas.height = outH;
                const capCtx = capCanvas.getContext('2d', { willReadFrequently: true });

                const frames = [];
                const forwardOnly = preset === 'ab' && node.data.animLoop === 'forward';
                for (let i = 0; i < totalFrames; i++) {
                    if (disposed) return;
                    const u = forwardOnly && totalFrames > 1 ? i / (totalFrames - 1) : i / totalFrames;
                    applyAnimPose(u, preset, { baseCam: savedState, hideSelection: true });
                    renderSortedFrame({ targetCtx: capCtx, targetW: outW, targetH: outH, dpr: 1 });
                    frames.push(capCtx.getImageData(0, 0, outW, outH).data);
                    if (i % 3 === 0 || i === totalFrames - 1) {
                        exportBtn.textContent = `Rendering ${i + 1}/${totalFrames}…`;
                        await new Promise(r => setTimeout(r, 0));
                    }
                }

                exportBtn.textContent = 'Encoding GIF…';
                await new Promise(r => setTimeout(r, 10));
                const gifBytes = encodeGif(frames, outW, outH, { delayCs: Math.round(100 / fps), loop: 0 });
                const blob = new Blob([gifBytes], { type: 'image/gif' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `3d-layers-${preset}.gif`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1500);
            } catch (err) {
                console.error('GIF export failed:', err);
                alert(`GIF export failed: ${err.message}`);
            } finally {
                exportingGif = false;
                restoreCameraState(savedState);
                exportBtn.disabled = false;
                syncExportLabel();
            }
        });
        syncKfUI();
        applyViewportAspect();

        node.syncSettingsUI = () => {
            spreadIn.value = node.data.spread ?? 100;
            nodeEl.querySelector('.l3d-spread-val').textContent = `${spreadIn.value}%`;
            fovIn.value = node.data.fov ?? 34;
            nodeEl.querySelector('.l3d-fov-val').textContent = `${fovIn.value}°`;
            if (!FRAME_CYCLE.includes(node.data.frameMode)) node.data.frameMode = 'tight';
            syncFrameUI();
            stageEl.style.background = node.data.bgColor || '#1a1e24';
            if (renderer) renderer.setClearColor(node.data.bgColor || '#1a1e24', 1);
            swayBtn.classList.toggle('active', !!node.data.sway);
            animSel.value = node.data.animPreset || 'explode';
            loopSel.value = node.data.animLoop || 'pingpong';
            durSel.value = String(node.data.animDuration || 3);
            fpsSel.value = String(node.data.animFps || 15);
            widthSel.value = String(node.data.animWidth || 640);
            ratioSel.value = node.data.animRatio || 'auto';
            syncKfUI();
            applyViewportAspect();
            if (node.data.connectedImages.length > 0 || !node.data.layers.some(l => l.kind === 'node')) {
                refreshAll();
            } else {
                renderList();
            }
        };

        node.data._cleanup3d = () => {
            disposed = true;
            if (animId) cancelAnimationFrame(animId);
            rafRunning = false;
            resizeObs?.disconnect();
            for (const entry of meshMap.values()) disposeMeshEntry(entry);
            meshMap.clear();
            imageCache.clear();
            controls?.dispose();
            // Do NOT dispose sharedRenderer — it is shared across all 3D Layers nodes
            renderer = null;
            scene = null;
        };

        nodeEl.querySelector('.node-close').addEventListener('click', () => {
            node.data._cleanup3d?.();
            callbacks.removeNode(nodeId);
        });
        nodeEl.querySelectorAll('.connection-point').forEach(pt => this.setupConnectionPoint(pt, nodeId, callbacks.startConnection));

        const resizeHandle = document.createElement('div');
        resizeHandle.className = 'resize-handle';
        nodeEl.appendChild(resizeHandle);
        this.setupNodeResize(nodeEl, node, resizeHandle, callbacks.startResize);
        this.setupNodeDragging(nodeEl, node, callbacks.startDrag);

        renderList();
        return node;
    }

    _buildHTML(nodeId) {
        return `
            ${this.createNodeHeader('3D Layers', 'i-layers')}
            <div class="node-content">
                <div class="l3d-stage">
                    <div class="l3d-viewport"></div>
                    <div class="l3d-empty">Connect layer images (or drop PNGs) to inspect &amp; stage in 3D</div>
                    <div class="l3d-hud">
                        <button class="l3d-pill l3d-view-btn active" data-view="iso" title="3/4 Exploded view">3/4</button>
                        <button class="l3d-pill l3d-view-btn" data-view="front" title="Front stacked view">Front</button>
                        <button class="l3d-pill l3d-view-btn" data-view="side" title="Side depth view">Side</button>
                        <button class="l3d-pill l3d-view-btn" data-view="top" title="Top view">Top</button>
                        <button class="l3d-pill l3d-sway-btn" title="Smooth 3D parallax sway">Sway</button>
                        <button class="l3d-pill l3d-frame-btn" title="Cycle frame style">Frames: Tight</button>
                        <button class="l3d-pill l3d-bg-btn" title="Cycle background">BG</button>
                    </div>
                </div>
                <div class="l3d-bar">
                    <button class="comp-add-btn l3d-add-btn" title="Add transparent PNG layers">
                        <svg class="icon"><use href="#i-plus"/></svg>Add PNG
                    </button>
                    <input type="file" accept="image/*" multiple style="display:none">
                    <span class="comp-hint">drag orbit · right-drag pan · scroll zoom · click layer</span>
                    <button class="icon-btn l3d-refresh-btn" title="Sync connected layers"><svg class="icon"><use href="#i-refresh"/></svg></button>
                </div>
                <div class="l3d-global">
                    <div class="comp-ctrl-row">
                        <span class="comp-ctrl-lbl">Spread</span>
                        <input class="comp-slider l3d-spread" type="range" min="0" max="250" value="100">
                        <span class="comp-ctrl-val l3d-spread-val">100%</span>
                    </div>
                    <div class="comp-ctrl-row">
                        <span class="comp-ctrl-lbl">FOV</span>
                        <input class="comp-slider l3d-fov" type="range" min="14" max="65" value="34">
                        <span class="comp-ctrl-val l3d-fov-val">34°</span>
                    </div>
                    <label class="format-option l3d-frames-toggle" title="Toggle white rounded frames on all layers">
                        <input type="checkbox" class="l3d-frames-check" checked>
                        <span>Show white frames</span>
                    </label>
                </div>
                <div class="comp-layers l3d-layers"></div>
                <div class="comp-controls l3d-layer-controls disabled">
                    <div class="comp-ctrl-row">
                        <span class="comp-ctrl-lbl">Depth Z</span>
                        <input class="comp-slider l3d-z" type="range" min="-150" max="150" value="0">
                        <span class="comp-ctrl-val l3d-z-val">0</span>
                    </div>
                    <div class="comp-ctrl-row">
                        <span class="comp-ctrl-lbl">Shift X</span>
                        <input class="comp-slider l3d-x" type="range" min="-100" max="100" value="0">
                        <span class="comp-ctrl-val l3d-x-val">0</span>
                    </div>
                    <div class="comp-ctrl-row">
                        <span class="comp-ctrl-lbl">Shift Y</span>
                        <input class="comp-slider l3d-y" type="range" min="-100" max="100" value="0">
                        <span class="comp-ctrl-val l3d-y-val">0</span>
                    </div>
                    <div class="comp-ctrl-row">
                        <span class="comp-ctrl-lbl">Scale</span>
                        <input class="comp-slider l3d-scale" type="range" min="25" max="200" value="100">
                        <span class="comp-ctrl-val l3d-scale-val">100%</span>
                    </div>
                    <div class="comp-ctrl-row">
                        <span class="comp-ctrl-lbl">Opacity</span>
                        <input class="comp-slider l3d-opacity" type="range" min="0" max="100" value="100">
                        <span class="comp-ctrl-val l3d-opacity-val">100%</span>
                    </div>
                </div>
                <div class="l3d-gif-box">
                    <div class="l3d-gif-head">
                        <span>Camera Animation &amp; GIF Export</span>
                    </div>
                    <div class="l3d-gif-row">
                        <select class="output-format-select l3d-anim-select" title="Camera animation preset">
                            <option value="explode" selected>Explode &amp; Orbit</option>
                            <option value="zoomin">Dolly Zoom In</option>
                            <option value="pan">Pan Across</option>
                            <option value="sway">Parallax Sway</option>
                            <option value="orbit">Orbit 360°</option>
                            <option value="ab">Custom A → B</option>
                        </select>
                        <button class="l3d-preview-btn" title="Preview animation in 3D">▶ Preview</button>
                    </div>
                    <div class="l3d-kf-row" style="display:none">
                        <button class="l3d-kf-btn l3d-set-a" title="Save current camera, FOV &amp; spread as Start">Set A</button>
                        <button class="l3d-kf-btn l3d-set-b" title="Save current camera, FOV &amp; spread as End">Set B</button>
                        <select class="output-format-select l3d-loop-select" title="Loop style">
                            <option value="pingpong" selected>A↔B Loop</option>
                            <option value="forward">A→B</option>
                        </select>
                    </div>
                    <div class="l3d-gif-params">
                        <select class="output-format-select l3d-ratio-select" title="Export aspect ratio">
                            <option value="auto" selected>Format: Auto</option>
                            <option value="1:1">1:1</option>
                            <option value="4:5">4:5</option>
                            <option value="9:16">9:16</option>
                            <option value="16:9">16:9</option>
                            <option value="3:2">3:2</option>
                            <option value="4:3">4:3</option>
                            <option value="21:9">21:9</option>
                        </select>
                        <select class="output-format-select l3d-dur-select" title="Duration">
                            <option value="2">2s</option>
                            <option value="3" selected>3s</option>
                            <option value="4">4s</option>
                            <option value="6">6s</option>
                        </select>
                        <select class="output-format-select l3d-fps-select" title="Frames per second">
                            <option value="12">12 fps</option>
                            <option value="15" selected>15 fps</option>
                            <option value="20">20 fps</option>
                        </select>
                        <select class="output-format-select l3d-width-select" title="Longest edge size">
                            <option value="480">480px</option>
                            <option value="640" selected>640px</option>
                            <option value="800">800px</option>
                        </select>
                    </div>
                    <button class="node-btn l3d-export-gif-btn">Export GIF</button>
                </div>
            </div>
            ${this.createConnectionPoints(nodeId, true, true)}
        `;
    }
}
