// Motor gràfic del Mapa Generatiu de 4 Capes (HTML5 Canvas + camps de color)
import { genreColor, state } from "./api.js";

const WORLD_MIN = -1450;
const WORLD_MAX = 1450;
const WORLD_SIZE = WORLD_MAX - WORLD_MIN;

// Llindars de zoom semàntic per a les 4 capes
export function layerFromScale(scale) {
  if (scale < 0.72) return 1;
  if (scale < 1.35) return 2;
  if (scale < 2.35) return 3;
  return 4;
}

export function layerAfterZoom(currentLayer, currentScale, nextScale) {
  return nextScale > currentScale ? Math.max(currentLayer, layerFromScale(nextScale)) : currentLayer;
}

export const LAYER_META = {
  1: { name: "Gèneres", desc: "Taques de gèneres difuses i superposades", targetScale: 0.36 },
  2: { name: "Subgèneres", desc: "Subdivisions cromàtiques dels gèneres", targetScale: 0.96 },
  3: { name: "Artistes", desc: "Connexions blanques entre artistes relacionats", targetScale: 1.75 },
  4: { name: "Cançons", desc: "Connexions vermelles entre cançons del mateix artista", targetScale: 3.1 },
};

export class MusicMapEngine {
  constructor(canvas, callbacks) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.callbacks = callbacks || {};

    this.cam = { x: 0, y: 20, scale: 0.36 };
    this.animTarget = null;
    this.modeLock = false;
    this.dragging = false;
    this.dragMoved = false;
    this.activePointers = new Map();
    this.pinching = false;
    this.pinchDistance = 0;
    this.lastPointer = { x: 0, y: 0 };
    this.hoveredNode = null;
    this.customPins = [];
    this.pendingPinId = null;
    this.draggingPinId = null;
    this.draggingPinStart = null;

    // Camps de gènere i subgènere pre-renderitzats en buffers offscreen
    this.l1Buffer = null;
    this.l2Buffer = null;
    this.bufferResolution = 1024;
    this.avatarImageCache = new Map();

    this.hitTargets = [];
    this._bindEvents();
    this._startLoop();
  }

  _bindEvents() {
    window.addEventListener("resize", () => this.resize());
    this.resize();

    this.canvas.addEventListener("pointerdown", (e) => {
      this.canvas.setPointerCapture(e.pointerId);
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.animTarget = null;
      this.modeLock = false;
      if (this.activePointers.size > 1) {
        if (this.draggingPinId) this.callbacks.onPinMoveEnd?.(this.draggingPinId);
        this.draggingPinId = null;
        this.draggingPinStart = null;
        this.dragging = false;
        this.dragMoved = true;
        this.pinching = true;
        this.pinchDistance = this._activePointerDistance();
        return;
      }
      this.dragMoved = false;
      this.lastPointer = { x: e.clientX, y: e.clientY };
      const rect = this.canvas.getBoundingClientRect();
      const hit = this._hitTest(e.clientX - rect.left, e.clientY - rect.top);
      if (hit?.type === "custom-pin") {
        this.draggingPinId = hit.data.id;
        this.draggingPinStart = { x: hit.data.x, y: hit.data.y };
        this.dragging = false;
        this.canvas.style.cursor = "grabbing";
      } else {
        this.draggingPinId = null;
        this.draggingPinStart = null;
        this.dragging = true;
      }
    });

    this.canvas.addEventListener("pointermove", (e) => {
      if (this.activePointers.has(e.pointerId)) {
        this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (this.pinching && this.activePointers.size > 1) {
        const distance = this._activePointerDistance();
        if (this.pinchDistance > 0 && distance > 0) {
          const points = Array.from(this.activePointers.values()).slice(0, 2);
          const rect = this.canvas.getBoundingClientRect();
          const midpointX = (points[0].x + points[1].x) / 2 - rect.left;
          const midpointY = (points[0].y + points[1].y) / 2 - rect.top;
          this._zoomAt(distance / this.pinchDistance, midpointX, midpointY);
        }
        this.pinchDistance = distance;
        this.dragMoved = true;
        return;
      }

      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (this.draggingPinId) {
        const dx = e.clientX - this.lastPointer.x;
        const dy = e.clientY - this.lastPointer.y;
        if (Math.hypot(dx, dy) > 3) this.dragMoved = true;
        const pin = this.customPins.find((item) => item.id === this.draggingPinId);
        if (pin) {
          const point = this.screenToPinWorld(sx, sy);
          pin.x = point.x;
          pin.y = point.y;
        }
        this.lastPointer = { x: e.clientX, y: e.clientY };
      } else if (this.dragging) {
        const dx = e.clientX - this.lastPointer.x;
        const dy = e.clientY - this.lastPointer.y;
        if (Math.hypot(dx, dy) > 3) this.dragMoved = true;
        this.cam.x -= dx / this.cam.scale;
        this.cam.y -= dy / this.cam.scale;
        this.lastPointer = { x: e.clientX, y: e.clientY };
      } else {
        const hit = this._hitTest(sx, sy);
        this.hoveredNode = hit;
        this.canvas.style.cursor = hit?.type === "custom-pin" ? "grab" : hit ? "pointer" : "grab";
      }
    });

    const finishPointer = (e, cancelled = false) => {
      const wasPinching = this.pinching;
      if (this.activePointers.has(e.pointerId)) {
        this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (this.draggingPinId) {
        const pinId = this.draggingPinId;
        if (cancelled && this.draggingPinStart) {
          const pin = this.customPins.find((item) => item.id === pinId);
          if (pin) {
            pin.x = this.draggingPinStart.x;
            pin.y = this.draggingPinStart.y;
          }
        } else if (this.dragMoved) {
          this.callbacks.onPinMoveEnd?.(pinId);
        } else {
          this.callbacks.onPinSelect?.(pinId);
        }
        this.draggingPinId = null;
        this.draggingPinStart = null;
        this.activePointers.delete(e.pointerId);
        this.canvas.style.cursor = "grab";
        if (this.activePointers.size === 0) this.dragging = false;
        return;
      }
      if (!cancelled && !wasPinching && !this.dragMoved && this.activePointers.size === 1) {
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        if (this.pendingPinId) {
          const point = this.screenToPinWorld(sx, sy);
          const pinId = this.pendingPinId;
          this.pendingPinId = null;
          this.callbacks.onPinPlace?.(pinId, point.x, point.y);
        } else {
          const hit = this._hitTest(sx, sy);
          if (hit?.type === "custom-pin") this.callbacks.onPinSelect?.(hit.data.id);
          else this.callbacks.onSelect?.(hit);
        }
      }
      this.activePointers.delete(e.pointerId);
      if (wasPinching && this.activePointers.size === 1) {
        const remainingPointer = this.activePointers.values().next().value;
        this.lastPointer = { x: remainingPointer.x, y: remainingPointer.y };
        this.dragging = true;
        this.pinching = false;
        this.pinchDistance = 0;
        this.dragMoved = true;
      } else if (this.activePointers.size === 0) {
        this.dragging = false;
        this.pinching = false;
        this.pinchDistance = 0;
      }
      if (this.activePointers.size === 0) this.canvas.style.cursor = "grab";
    };

    this.canvas.addEventListener("pointerup", (e) => finishPointer(e));
    this.canvas.addEventListener("pointercancel", (e) => finishPointer(e, true));
    this.canvas.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    });
    this.canvas.addEventListener("drop", (e) => {
      const pinId = e.dataTransfer?.getData("application/x-beatlas-pin");
      if (!pinId) return;
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const point = this.screenToPinWorld(e.clientX - rect.left, e.clientY - rect.top);
      this.callbacks.onPinPlace?.(pinId, point.x, point.y);
    });

    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.animTarget = null;
        this.modeLock = false;
        const rect = this.canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.13 : 0.885;
        this._zoomAt(factor, mx, my);
      },
      { passive: false }
    );
  }

  _activePointerDistance() {
    const points = Array.from(this.activePointers.values()).slice(0, 2);
    if (points.length < 2) return 0;
    return Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
  }

  _zoomAt(factor, screenX, screenY) {
    const before = this.screenToWorld(screenX, screenY);
    const previousScale = this.cam.scale;
    this.cam.scale = Math.max(0.28, Math.min(5.6, this.cam.scale * factor));
    const after = this.screenToWorld(screenX, screenY);
    this.cam.x += before.x - after.x;
    this.cam.y += before.y - after.y;
    this._syncLayer(previousScale);
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = parent.clientWidth || 800;
    const h = parent.clientHeight || 600;
    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;
    this.width = w;
    this.height = h;
    this.dpr = dpr;
  }

  invalidateFieldBuffers() {
    this.l1Buffer = null;
    this.l2Buffer = null;
  }

  _buildFieldBuffer(layerNum) {
    const data = state.bootstrap;
    if (!data) return null;
    const size = this.bufferResolution;
    const off = document.createElement("canvas");
    off.width = size;
    off.height = size;
    const octx = off.getContext("2d");

    const toBuf = (val) => ((val - WORLD_MIN) / WORLD_SIZE) * size;
    const items = data.genres.filter((g) => g.layer === layerNum);

    octx.save();
    octx.filter = layerNum === 1 ? "blur(42px)" : "blur(26px)";
    octx.globalCompositeOperation = "screen";
    for (const genre of items) {
      const x = toBuf(genre.center_x);
      const y = toBuf(genre.center_y);
      const radius = (genre.spread_radius / WORLD_SIZE) * size * 1.18;
      const fill = octx.createRadialGradient(x, y, radius * 0.05, x, y, radius);
      fill.addColorStop(0, this._hexAlpha(genre.color_hex, 0.56));
      fill.addColorStop(0.5, this._hexAlpha(genre.color_hex, 0.22));
      fill.addColorStop(1, this._hexAlpha(genre.color_hex, 0));
      octx.fillStyle = fill;
      octx.beginPath();
      octx.arc(x, y, radius, 0, Math.PI * 2);
      octx.fill();
    }
    octx.restore();
    return off;
  }

  _hexAlpha(hex, alpha) {
    const clean = hex.replace("#", "");
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  worldToScreen(wx, wy) {
    return {
      x: (wx - this.cam.x) * this.cam.scale + this.width / 2,
      y: (wy - this.cam.y) * this.cam.scale + this.height / 2,
    };
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.width / 2) / this.cam.scale + this.cam.x,
      y: (sy - this.height / 2) / this.cam.scale + this.cam.y,
    };
  }

  screenToPinWorld(sx, sy) {
    const point = this.screenToWorld(sx, sy);
    return {
      x: Math.max(WORLD_MIN, Math.min(WORLD_MAX, point.x)),
      y: Math.max(WORLD_MIN, Math.min(WORLD_MAX, point.y)),
    };
  }

  setPins(pins) {
    this.customPins = pins;
  }

  setPendingPin(pinId) {
    this.pendingPinId = pinId;
  }

  focusOn(wx, wy, targetScale = null) {
    this.modeLock = targetScale !== null;
    if (targetScale !== null) {
      this._setLayer(layerFromScale(targetScale));
    }
    this.animTarget = {
      x: wx,
      y: wy,
      scale: targetScale ?? this.cam.scale,
    };
  }

  zoomToLayer(layerNum) {
    const meta = LAYER_META[layerNum];
    if (!meta) return;
    this.modeLock = true;
    this._setLayer(layerNum);
    const selectedNode = ["artist", "track"].includes(state.selectedNode?.type)
      ? state.selectedNode.data
      : null;
    this.animTarget = {
      x: selectedNode?.coord_x ?? this.cam.x,
      y: selectedNode?.coord_y ?? this.cam.y,
      scale: meta.targetScale,
    };
  }

  zoomBy(factor) {
    const target = Math.max(0.28, Math.min(5.6, this.cam.scale * factor));
    this.modeLock = false;
    this.animTarget = { x: this.cam.x, y: this.cam.y, scale: target };
  }

  resetView() {
    this.modeLock = true;
    this._setLayer(1);
    this.animTarget = { x: 0, y: 20, scale: 0.36 };
  }

  _setLayer(layer) {
    if (layer === state.mapLayer) return;
    state.mapLayer = layer;
    this.callbacks.onLayerChange?.(layer);
  }

  _syncLayer(previousScale = this.cam.scale) {
    if (this.modeLock) return;
    const l = layerAfterZoom(state.mapLayer, previousScale, this.cam.scale);
    if (l !== state.mapLayer) {
      this._setLayer(l);
    }
  }

  _hitTest(sx, sy) {
    for (let i = this.hitTargets.length - 1; i >= 0; i--) {
      const t = this.hitTargets[i];
      if (Math.hypot(sx - t.sx, sy - t.sy) <= t.r) {
        return { type: t.type, data: t.data };
      }
    }
    return null;
  }

  _startLoop() {
    const tick = () => {
      if (state.activeView === "map") {
        if (this.animTarget) {
          const previousScale = this.cam.scale;
          this.cam.x += (this.animTarget.x - this.cam.x) * 0.14;
          this.cam.y += (this.animTarget.y - this.cam.y) * 0.14;
          this.cam.scale += (this.animTarget.scale - this.cam.scale) * 0.14;
          this._syncLayer(previousScale);
          if (
            Math.abs(this.animTarget.x - this.cam.x) < 0.6 &&
            Math.abs(this.animTarget.y - this.cam.y) < 0.6 &&
            Math.abs(this.animTarget.scale - this.cam.scale) < 0.01
          ) {
            this.cam.x = this.animTarget.x;
            this.cam.y = this.animTarget.y;
            this.cam.scale = this.animTarget.scale;
            this.animTarget = null;
            this.modeLock = false;
            this._syncLayer();
          }
        }
        this.render();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  render() {
    const ctx = this.ctx;
    const data = state.bootstrap;
    if (!ctx || !this.width) return;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    // Fons subtil de graella espacial
    this._drawGrid(ctx);
    if (!data) {
      ctx.restore();
      return;
    }

    if (!this.l1Buffer) this.l1Buffer = this._buildFieldBuffer(1);
    if (!this.l2Buffer) this.l2Buffer = this._buildFieldBuffer(2);

    const activeLayer = state.mapLayer;
    this.hitTargets = [];

    const topLeft = this.worldToScreen(WORLD_MIN, WORLD_MIN);
    const worldPxSize = WORLD_SIZE * this.cam.scale;

    // 1. LAYER 1: GÈNERES (degradats continus; desaturats al baixar a capes inferiors)
    if (this.l1Buffer) {
      ctx.save();
      if (activeLayer >= 2) {
        ctx.filter = "saturate(15%)";
        ctx.globalAlpha = 0.35;
      } else {
        ctx.globalAlpha = 0.92;
      }
      ctx.drawImage(this.l1Buffer, topLeft.x, topLeft.y, worldPxSize, worldPxSize);
      ctx.restore();
    }

    // 2. LAYER 2: SUBGÈNERES (visible a L2+, desaturada a L3/L4)
    if (activeLayer >= 2 && this.l2Buffer) {
      ctx.save();
      if (activeLayer >= 3) {
        ctx.filter = "saturate(15%)";
        ctx.globalAlpha = 0.35;
      } else {
        ctx.globalAlpha = 0.92;
      }
      ctx.drawImage(this.l2Buffer, topLeft.x, topLeft.y, worldPxSize, worldPxSize);
      ctx.restore();
    }

    // Etiquetes L1
    this._drawGenreLabels(ctx, data.genres.filter((g) => g.layer === 1), activeLayer === 1 ? 1.0 : 0.36, 1);

    // Etiquetes L2
    if (activeLayer >= 2) {
      this._drawGenreLabels(ctx, data.genres.filter((g) => g.layer === 2), activeLayer === 2 ? 0.96 : 0.32, 2);
    }

    // Determinar si hi ha una cançó seleccionada a Layer 4 per destacar el seu artista a Layer 3
    const selectedTrack = state.selectedNode?.type === "track" ? state.selectedNode.data : null;
    const selectedArtist =
      state.selectedNode?.type === "artist"
        ? state.selectedNode.data
        : selectedTrack
        ? data.artists.find((a) => a.mbid === selectedTrack.artist_mbid)
        : null;

    // 3. LAYER 3: GRUPS I TERANYINA
    if (activeLayer >= 3) {
      this._drawLayer3(ctx, data, activeLayer, selectedArtist, selectedTrack);
    }

    // 4. LAYER 4: CANÇONS I TRAJECTÒRIES DISCOGRÀFIQUES
    if (activeLayer >= 4) {
      this._drawLayer4(ctx, data, selectedArtist, selectedTrack);
    }

    // 5. CAPA D'AVATARS (privacitat independent)
    this._drawAvatars(ctx, data);
    this._drawCustomPins(ctx);
    this._drawPersistentSelection(ctx, activeLayer);

    ctx.restore();
  }

  _drawGrid(ctx) {
    const step = 200;
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.035)";
    ctx.lineWidth = 1;
    const startW = this.screenToWorld(0, 0);
    const endW = this.screenToWorld(this.width, this.height);
    const x0 = Math.floor(startW.x / step) * step;
    const y0 = Math.floor(startW.y / step) * step;

    for (let x = x0; x <= endW.x; x += step) {
      const s = this.worldToScreen(x, 0);
      ctx.beginPath();
      ctx.moveTo(s.x, 0);
      ctx.lineTo(s.x, this.height);
      ctx.stroke();
    }
    for (let y = y0; y <= endW.y; y += step) {
      const s = this.worldToScreen(0, y);
      ctx.beginPath();
      ctx.moveTo(0, s.y);
      ctx.lineTo(this.width, s.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawGenreLabels(ctx, items, alpha, layer) {
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const g of items) {
      const p = this.worldToScreen(g.center_x, g.center_y);
      if (p.x < -120 || p.x > this.width + 120 || p.y < -80 || p.y > this.height + 80) continue;

      ctx.globalAlpha = alpha;
      ctx.font = layer === 1 ? '700 15px "Space Grotesk", sans-serif' : '600 12px "Inter", sans-serif';
      ctx.fillStyle = "rgba(18, 18, 18, 0.72)";
      ctx.fillText(g.name, p.x + 1, p.y + 1);
      ctx.fillStyle = layer === 1 ? "#FAF2D8" : "#F3F1EA";
      ctx.fillText(g.name, p.x, p.y);

      if (layer === state.mapLayer) {
        this.hitTargets.push({
          sx: p.x,
          sy: p.y,
          r: layer === 1 ? 42 : 28,
          type: layer === 1 ? "genre" : "subgenre",
          data: g,
        });
      }
    }
    ctx.restore();
  }

  _drawLayer3(ctx, data, activeLayer, selectedArtist, selectedTrack) {
    const artistMap = new Map(data.artists.map((a) => [a.mbid, a]));
    const activeArtistId = selectedArtist?.mbid || (this.hoveredNode?.type === "artist" ? this.hoveredNode.data.mbid : null);

    // Teranyina de similitud entre artistes
    ctx.save();
    for (const edge of data.artist_edges) {
      const a1 = artistMap.get(edge.source_mbid);
      const a2 = artistMap.get(edge.target_mbid);
      if (!a1 || !a2) continue;

      const isConnectedToActive = activeArtistId && (a1.mbid === activeArtistId || a2.mbid === activeArtistId);
      if (state.webMode === "selected" && !isConnectedToActive) continue;

      const p1 = this.worldToScreen(a1.coord_x, a1.coord_y);
      const p2 = this.worldToScreen(a2.coord_x, a2.coord_y);

      let edgeAlpha = activeLayer === 4 ? 0.08 : 0.14 + edge.weight * 0.22;
      if (isConnectedToActive) edgeAlpha = 0.85;
      if (state.webMode === "selected" && isConnectedToActive) edgeAlpha = 0.92;

      ctx.strokeStyle = `rgba(255, 255, 255, ${edgeAlpha})`;
      ctx.lineWidth = (0.8 + edge.weight * 3.1) * (isConnectedToActive ? 1.2 : 1.0);

      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
    ctx.restore();

    // Nodes d'Artistes (Layer 3)
    for (const a of data.artists) {
      const p = this.worldToScreen(a.coord_x, a.coord_y);
      if (p.x < -60 || p.x > this.width + 60 || p.y < -60 || p.y > this.height + 60) continue;

      const isSelectedArtist = selectedArtist?.mbid === a.mbid;
      const isHovered = this.hoveredNode?.type === "artist" && this.hoveredNode.data.mbid === a.mbid;
      // Regla L4 -> L3: a la capa 4, la L3 queda atenuada EXCEPTE si la cançó seleccionada pertany a aquest grup!
      const restoredByTrack = Boolean(selectedTrack && selectedTrack.artist_mbid === a.mbid);
      const attenuated = activeLayer === 4 && !restoredByTrack && !isSelectedArtist;

      const col = genreColor(a.primary_genre_id);
      const radius = isSelectedArtist || restoredByTrack ? 11.5 : 8.2;

      ctx.save();
      if (attenuated) {
        ctx.filter = "saturate(15%)";
        ctx.globalAlpha = 0.35;
      }

      if (isSelectedArtist || restoredByTrack || isHovered) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius + 7, 0, Math.PI * 2);
        ctx.fillStyle = this._hexAlpha(col, 0.34);
        ctx.fill();
      }

      // Disc estil vinil per al grup
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = "#1E1E1E";
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = col;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(p.x, p.y, radius * 0.38, 0, Math.PI * 2);
      ctx.fillStyle = "#FAF2D8";
      ctx.fill();

      // Etiqueta
      ctx.font = restoredByTrack || isSelectedArtist ? '700 12px "Inter", sans-serif' : '600 11px "Inter", sans-serif';
      ctx.textAlign = "center";
      ctx.fillStyle = "rgba(15,15,15,0.85)";
      ctx.fillText(a.name, p.x + 1, p.y - radius - 6);
      ctx.fillStyle = restoredByTrack || isSelectedArtist ? "#FAF2D8" : "#ECEAE2";
      ctx.fillText(a.name, p.x, p.y - radius - 7);
      ctx.restore();

      this.hitTargets.push({ sx: p.x, sy: p.y, r: radius + 7, type: "artist", data: a });
    }
  }

  _drawLayer4(ctx, data, selectedArtist, selectedTrack) {
    // Agrupar cançons per artista per dibuixar les línies de trajectòria discogràfica
    const byArtist = new Map();
    for (const t of data.tracks) {
      if (!byArtist.has(t.artist_mbid)) byArtist.set(t.artist_mbid, []);
      byArtist.get(t.artist_mbid).push(t);
    }

    const activeArtistId = selectedTrack?.artist_mbid || selectedArtist?.mbid || (this.hoveredNode?.type === "track" ? this.hoveredNode.data.artist_mbid : null);

    // Dibuixar línies entre cançons del mateix grup
    ctx.save();
    for (const [artistId, list] of byArtist.entries()) {
      const sorted = [...list].sort((a, b) => a.year - b.year);
      const isHighlight = activeArtistId === artistId;
      ctx.strokeStyle = isHighlight ? "#FF4D5A" : "rgba(255, 77, 90, 0.2)";
      ctx.lineWidth = isHighlight ? 2.8 : 1.0;
      ctx.setLineDash(isHighlight ? [] : [4, 4]);

      ctx.beginPath();
      sorted.forEach((tr, idx) => {
        const p = this.worldToScreen(tr.coord_x, tr.coord_y);
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();

      // Si una cançó està seleccionada, també connectem el grup pare (L3) amb les seves cançons (L4)
      if (isHighlight) {
        const parent = data.artists.find((a) => a.mbid === artistId);
        if (parent) {
          const ap = this.worldToScreen(parent.coord_x, parent.coord_y);
          ctx.save();
          ctx.setLineDash([2, 3]);
          ctx.strokeStyle = "rgba(255, 77, 90, 0.65)";
          ctx.lineWidth = 1.4;
          for (const tr of sorted) {
            const tp = this.worldToScreen(tr.coord_x, tr.coord_y);
            ctx.beginPath();
            ctx.moveTo(ap.x, ap.y);
            ctx.lineTo(tp.x, tp.y);
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    }
    ctx.restore();

    // Dibuixar nodes de cançons amb control anti-solapament d'etiquetes
    const drawnLabelBoxes = [];
    for (const tr of data.tracks) {
      const p = this.worldToScreen(tr.coord_x, tr.coord_y);
      if (p.x < -50 || p.x > this.width + 50 || p.y < -50 || p.y > this.height + 50) continue;

      const isSelected = selectedTrack?.mbid === tr.mbid;
      const sameArtist = activeArtistId && tr.artist_mbid === activeArtistId;
      const dimmed = activeArtistId && !sameArtist;
      const col = genreColor(tr.primary_genre_id);
      const r = isSelected ? 7.5 : sameArtist ? 6.0 : 4.5;

      ctx.save();
      ctx.globalAlpha = dimmed ? 0.35 : 0.96;

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 6, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(250, 242, 216, 0.35)";
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.lineWidth = isSelected ? 2.2 : 1.2;
      ctx.strokeStyle = isSelected ? "#FAF2D8" : "#121212";
      ctx.stroke();

      const wantLabel = sameArtist || isSelected || (!dimmed && this.cam.scale >= 2.75) || this.cam.scale >= 3.8;
      if (wantLabel) {
        const lx = p.x + r + 4;
        const ly = p.y;
        const overlaps = !sameArtist && !isSelected && drawnLabelBoxes.some((b) => Math.abs(b.x - lx) < 115 && Math.abs(b.y - ly) < 16);
        if (!overlaps) {
          drawnLabelBoxes.push({ x: lx, y: ly });
          ctx.font = isSelected ? '700 11px "Inter", sans-serif' : '500 10px "Inter", sans-serif';
          ctx.textAlign = "left";
          ctx.fillStyle = "rgba(12,12,12,0.85)";
          ctx.fillText(`${tr.title} (${tr.year})`, lx + 1, p.y + 4);
          ctx.fillStyle = isSelected ? "#FAF2D8" : "#E6E3DA";
          ctx.fillText(`${tr.title} (${tr.year})`, lx, p.y + 3);
        }
      }
      ctx.restore();

      this.hitTargets.push({ sx: p.x, sy: p.y, r: r + 6, type: "track", data: tr });
    }
  }

  _drawAvatars(ctx, data) {
    const me = data.me;
    const showMine = me?.privacy_settings?.show_my_avatar ?? true;
    const seeOthers = me?.privacy_settings?.see_other_avatars ?? true;

    for (const prof of data.profiles) {
      const isMe = prof.id === me.id;
      if (isMe && !showMine) continue;
      if (!isMe && (!seeOthers || !prof.visible_on_map)) continue;

      const p = this.worldToScreen(prof.pos_x, prof.pos_y);
      if (p.x < -50 || p.x > this.width + 50 || p.y < -50 || p.y > this.height + 50) continue;

      const r = isMe ? 15 : 12;
      const bg = prof.avatar_config?.bg || "#FAF2D8";
      const fg = prof.avatar_config?.fg || "#4A4A4A";
      const avatarImage = prof.avatar_image_url ? this._loadAvatarImage(prof.avatar_image_url) : null;

      ctx.save();
      if (isMe) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 6, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(250, 242, 216, 0.55)";
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Cercle avatar
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = bg;
      ctx.fill();

      if (avatarImage) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(avatarImage, p.x - r, p.y - r, r * 2, r * 2);
        ctx.restore();
      } else {
        // Icona simplificada de nota musical quan no hi ha foto disponible.
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.arc(p.x - 1, p.y - 2, r * 0.28, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y + r * 0.72, r * 0.48, Math.PI, 0);
        ctx.fill();
        ctx.strokeStyle = fg;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(p.x + r * 0.22, p.y - 2);
        ctx.lineTo(p.x + r * 0.28, p.y - r * 0.56);
        ctx.lineTo(p.x + r * 0.52, p.y - r * 0.42);
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#161616";
      ctx.stroke();

      // Etiqueta username
      ctx.font = isMe ? '700 10.5px "Inter", sans-serif' : '600 10px "Inter", sans-serif';
      ctx.textAlign = "center";
      const label = isMe ? `@${prof.username} (Tu)` : `@${prof.username}`;
      const tw = ctx.measureText(label).width + 10;
      ctx.fillStyle = "rgba(18, 18, 18, 0.88)";
      ctx.beginPath();
      ctx.roundRect(p.x - tw / 2, p.y + r + 4, tw, 16, 8);
      ctx.fill();
      ctx.fillStyle = isMe ? "#FAF2D8" : "#E0DDD3";
      ctx.fillText(label, p.x, p.y + r + 15);
      ctx.restore();

      this.hitTargets.push({ sx: p.x, sy: p.y, r: r + 6, type: "profile", data: prof });
    }
  }

  _loadAvatarImage(url) {
    let entry = this.avatarImageCache.get(url);
    if (entry) return entry.loaded ? entry.image : null;

    const image = new Image();
    entry = { image, loaded: false };
    image.onload = () => {
      entry.loaded = true;
    };
    image.onerror = () => {
      console.warn("No s'ha pogut carregar una foto de perfil del mapa.");
    };
    this.avatarImageCache.set(url, entry);
    image.src = url;
    return null;
  }

  _drawCustomPins(ctx) {
    for (const pin of this.customPins) {
      if (!Number.isFinite(pin.x) || !Number.isFinite(pin.y)) continue;
      const p = this.worldToScreen(pin.x, pin.y);
      if (p.x < -180 || p.x > this.width + 180 || p.y < -60 || p.y > this.height + 60) continue;

      ctx.save();
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.arc(p.x, p.y - 4, 10, Math.PI, 0);
      ctx.lineTo(p.x + 7, p.y + 1);
      ctx.lineTo(p.x, p.y + 15);
      ctx.lineTo(p.x - 7, p.y + 1);
      ctx.closePath();
      ctx.fillStyle = pin.color;
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#101515";
      ctx.stroke();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = "#FFFFFF";
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(p.x, p.y - 4, 3, 0, Math.PI * 2);
      ctx.fillStyle = "#10201E";
      ctx.fill();

      ctx.font = '600 10px "Inter", sans-serif';
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const maxTextWidth = 136;
      const name = String(pin.name || "Pin");
      const textWidth = Math.min(ctx.measureText(name).width, maxTextWidth);
      const labelX = p.x + 12;
      const labelY = p.y - 22;
      ctx.beginPath();
      ctx.roundRect(labelX, labelY, textWidth + 20, 18, 8);
      ctx.fillStyle = "rgba(12, 20, 20, 0.94)";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = pin.color;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(labelX + 8, labelY + 9, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = pin.color;
      ctx.fill();
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(name, labelX + 14, labelY + 9, maxTextWidth);
      ctx.restore();

      this.hitTargets.push({ sx: p.x, sy: p.y + 2, r: 19, type: "custom-pin", data: pin });
    }
  }

  _drawPersistentSelection(ctx, activeLayer) {
    const selected = state.selectedNode;
    if (!selected || (selected.type !== "artist" && selected.type !== "track")) return;
    if ((selected.type === "artist" && activeLayer >= 3) || (selected.type === "track" && activeLayer >= 4)) return;

    const node = selected.data;
    const p = this.worldToScreen(node.coord_x, node.coord_y);
    if (p.x < -70 || p.x > this.width + 70 || p.y < -70 || p.y > this.height + 70) return;

    const isTrack = selected.type === "track";
    const color = genreColor(node.primary_genre_id);
    const radius = isTrack ? 8 : 11.5;

    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius + 9, 0, Math.PI * 2);
    ctx.fillStyle = this._hexAlpha(color, 0.38);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = isTrack ? color : "#1E1E1E";
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#FAF2D8";
    ctx.stroke();

    if (!isTrack) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius * 0.38, 0, Math.PI * 2);
      ctx.fillStyle = "#FAF2D8";
      ctx.fill();
    }

    const label = isTrack ? `${node.title} (${node.year})` : node.name;
    ctx.font = '700 12px "Inter", sans-serif';
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(12,12,12,0.9)";
    ctx.fillText(label, p.x + radius + 5, p.y + 4 + 1);
    ctx.fillStyle = "#FAF2D8";
    ctx.fillText(label, p.x + radius + 4, p.y + 4);
    ctx.restore();

    this.hitTargets.push({
      sx: p.x,
      sy: p.y,
      r: radius + 9,
      type: selected.type,
      data: node,
    });
  }
}
