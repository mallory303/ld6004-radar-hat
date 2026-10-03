/*
 * radar-screen-card — classic radar scope for HLK-LD6004 targets
 * Configurable FOV (default 120°), rotating sweep with phosphor afterglow,
 * targets plotted by angle + distance from target X/Y/Z sensors.
 * Plane selector buttons: X-Y (top), X-Z (front), Y-Z (side).
 *
 * Lovelace usage:
 *   type: custom:radar-screen-card
 *   max_range: 6            # metres (outer ring)
 *   fov: 120                # degrees, total fan width
 *   plane: x-y              # initial plane: x-y | x-z | y-z
 *   targets:                # optional, defaults to sensor.radar_ld6004_target_N_*
 *     - x: sensor.radar_ld6004_target_0_x
 *       y: sensor.radar_ld6004_target_0_y
 *       z: sensor.radar_ld6004_target_0_z
 */

const PLANES = {
  'x-y': { lat: 'x', fwd: 'y', label: 'X-Y top' },
  'x-z': { lat: 'x', fwd: 'z', label: 'X-Z front' },
  'y-z': { lat: 'y', fwd: 'z', label: 'Y-Z side' },
};

class RadarScreenCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._targets = [];
    this._sweep = -Math.PI / 2;
    this._raf = null;
    this._plane = 'x-y';
    this._flip = localStorage.getItem('radar-screen-flip') === '1';
  }

  setConfig(config) {
    this._config = config || {};
    this._maxRange = Number(this._config.max_range) || 6;
    this._fov = (Number(this._config.fov) || 120) * Math.PI / 180;
    this._plane = PLANES[this._config.plane] ? this._config.plane : 'x-y';
    this._nTargets = this._config.targets ? this._config.targets.length : 3;
    this._cfgTargets = this._config.targets || [0, 1, 2].map(i => ({
      x: `sensor.radar_ld6004_target_${i}_x`,
      y: `sensor.radar_ld6004_target_${i}_y`,
      z: `sensor.radar_ld6004_target_${i}_z`,
    }));
    this._build();
  }

  set hass(hass) {
    this._hass = hass;
    const p = PLANES[this._plane];
    for (let i = 0; i < this._nTargets; i++) {
      const t = this._cfgTargets[i];
      const sa = hass.states[t[p.lat]], sb = hass.states[t[p.fwd]];
      if (!sa || !sb) continue;
      let lat = parseFloat(sa.state), fwd = parseFloat(sb.state);
      if (this._flip) lat = -lat;
      const valid = isFinite(lat) && isFinite(fwd) && (lat !== 0 || fwd !== 0);
      const dist = valid ? Math.hypot(lat, fwd) : 0;
      this._targets[i] = {
        lat, fwd,
        valid: valid && dist > 0.05 && dist <= this._maxRange * 1.05,
        dist,
        angle: valid ? Math.atan2(lat, fwd) : 0,
        lastSeen: valid ? performance.now() : (this._targets[i] ? this._targets[i].lastSeen : 0),
        id: String(i),
      };
    }
  }

  _build() {
    const root = this.shadowRoot;
    root.innerHTML = `
      <style>
        :host { display: block; }
        ha-card { overflow: hidden; background: #02120a; }
        canvas { display: block; width: 100%; aspect-ratio: 1 / 0.75; }
        .planes { display: flex; gap: 6px; padding: 8px 8px 0; }
        .planes button {
          flex: 1; background: #03220f; color: rgba(55,255,112,0.55);
          border: 1px solid rgba(55,255,112,0.35); border-radius: 4px;
          font: 12px monospace; padding: 5px 0; cursor: pointer; letter-spacing: 1px;
        }
        .planes button.active {
          background: rgba(55,255,112,0.18); color: #7dffab;
          border-color: #37ff70; box-shadow: 0 0 8px rgba(55,255,112,0.35);
        }
      </style>
      <ha-card>
        <div class="planes">
          ${Object.entries(PLANES).map(([k, v]) =>
            `<button data-plane="${k}">${v.label}</button>`).join('')}
          <button data-flip="1" style="flex:0.6">⇋ flip</button>
        </div>
        <canvas></canvas>
      </ha-card>`;
    this._canvas = root.querySelector('canvas');
    this._ctx = this._canvas.getContext('2d');
    root.querySelectorAll('button[data-plane]').forEach(b => {
      b.addEventListener('click', () => {
        this._plane = b.dataset.plane;
        this._targets = [];
        this._syncButtons();
        if (this._hass) this.hass = this._hass; // recompute with new plane
      });
    });
    root.querySelector('button[data-flip]').addEventListener('click', () => {
      this._flip = !this._flip;
      localStorage.setItem('radar-screen-flip', this._flip ? '1' : '0');
      this._targets = [];
      this._syncButtons();
      if (this._hass) this.hass = this._hass;
    });
    this._syncButtons();
    if (!this._raf) this._loop();
  }

  _syncButtons() {
    this.shadowRoot.querySelectorAll('button[data-plane]').forEach(b =>
      b.classList.toggle('active', b.dataset.plane === this._plane));
    this.shadowRoot.querySelector('button[data-flip]')
      .classList.toggle('active', this._flip);
  }

  connectedCallback() { if (this._ctx && !this._raf) this._loop(); }
  disconnectedCallback() { cancelAnimationFrame(this._raf); this._raf = null; }

  _loop() {
    this._raf = requestAnimationFrame(() => this._loop());
    if (!this._ctx) return;
    const now = performance.now();
    const dpr = window.devicePixelRatio || 1;
    const c = this._canvas;
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const ctx = this._ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#02120a';
    ctx.fillRect(0, 0, w, h);

    const ox = w / 2, oy = h * 0.93;
    const R = Math.min(w / (2 * Math.sin(this._fov / 2) + 0.05), h * 0.86);
    const a0 = -Math.PI / 2 - this._fov / 2;
    const a1 = -Math.PI / 2 + this._fov / 2;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.arc(ox, oy, R, a0, a1);
    ctx.closePath();
    ctx.clip();

    // range rings + spokes
    ctx.strokeStyle = 'rgba(55,255,112,0.25)';
    ctx.lineWidth = 1;
    const ringStep = this._maxRange <= 4 ? 1 : 2;
    for (let r = ringStep; r <= this._maxRange; r += ringStep) {
      ctx.beginPath();
      ctx.arc(ox, oy, R * r / this._maxRange, a0, a1);
      ctx.stroke();
    }
    const spokes = Math.round(this._fov * 180 / Math.PI / 30);
    for (let i = 0; i <= spokes; i++) {
      const a = a0 + (this._fov * i / spokes);
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + R * Math.cos(a), oy + R * Math.sin(a));
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(55,255,112,0.6)';
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.arc(ox, oy, R, a0, a1);
    ctx.closePath();
    ctx.stroke();

    // sweep beam with afterglow
    this._sweep += 0.012;
    const half = this._fov / 2;
    if (this._sweep - a0 > this._fov + half) this._sweep = a0 - half;
    for (let i = 0; i < 40; i++) {
      const a = this._sweep - i * 0.012;
      if (a < a0 || a > a1) continue;
      const alpha = 0.35 * (1 - i / 40);
      const g = ctx.createLinearGradient(ox, oy, ox + R * Math.cos(a), oy + R * Math.sin(a));
      g.addColorStop(0, 'rgba(55,255,112,0)');
      g.addColorStop(1, `rgba(55,255,112,${alpha})`);
      ctx.strokeStyle = g;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + R * Math.cos(a), oy + R * Math.sin(a));
      ctx.stroke();
    }

    // targets
    ctx.font = `${Math.max(10, R * 0.045)}px monospace`;
    for (const t of this._targets) {
      if (!t || !t.valid) continue;
      const a = -Math.PI / 2 + t.angle;
      const px = ox + R * (t.dist / this._maxRange) * Math.cos(a);
      const py = oy + R * (t.dist / this._maxRange) * Math.sin(a);
      const beamDelta = ((this._sweep - a) % this._fov + this._fov) % this._fov;
      const glow = Math.max(0.15, 1 - beamDelta / (this._fov * 0.9));
      const age = (now - t.lastSeen) / 1000;
      const fade = age < 0.5 ? 1 : Math.max(0, 1 - (age - 0.5) / 1.5);
      if (fade <= 0) continue;
      const b = glow * fade;
      const rad = Math.max(3, R * 0.022);
      const grad = ctx.createRadialGradient(px, py, 0, px, py, rad * 3);
      grad.addColorStop(0, `rgba(160,255,190,${b})`);
      grad.addColorStop(0.4, `rgba(55,255,112,${b * 0.7})`);
      grad.addColorStop(1, 'rgba(55,255,112,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(px, py, rad * 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(120,255,160,${Math.min(1, b + 0.2)})`;
      ctx.fillText(`${t.dist.toFixed(1)}m`, px + rad * 2.2, py - rad);
    }
    ctx.restore();

    // range labels along boresight + axis labels
    ctx.fillStyle = 'rgba(55,255,112,0.55)';
    ctx.font = `${Math.max(9, R * 0.035)}px monospace`;
    for (let r = ringStep; r <= this._maxRange; r += ringStep) {
      ctx.fillText(`${r}m`, ox + 4, oy - R * r / this._maxRange + 3);
    }
    const p = PLANES[this._plane];
    ctx.fillText(`-${(this._fov * 90 / Math.PI).toFixed(0)}°`,
      ox + R * Math.cos(a0) + 6, oy + R * Math.sin(a0) - 6);
    ctx.fillText(`+${(this._fov * 90 / Math.PI).toFixed(0)}°`,
      ox + R * Math.cos(a1) - 34, oy + R * Math.sin(a1) - 6);
    ctx.fillText(`${p.lat}→`, ox - R - 4, oy - 8);
    ctx.fillText(`${p.fwd}↑`, ox + 6, oy - 16);
  }
}

customElements.define('radar-screen-card', RadarScreenCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: 'radar-screen-card',
  name: 'Radar Screen',
  description: 'Classic radar scope for LD6004 targets (angle + distance, plane-selectable)',
});
