/**
 * Dust Duel 3D — Enhanced Graphics & Tactical Physics Engine
 * Graphics:
 *  - Procedural Albedo + Bump maps (sandstone, cobbled sand, timber crates, ribbed steel)
 *  - Dynamic muzzle flash PointLights, spinning brass shell casings, multi-particle dust/spark bursts,
 *    and bullet impact marks
 *  - ACES Filmic tone mapping, soft PCF shadows, sun-glow skybox, sandbag barricades & banners
 *  - Elimination collapse animation & subtle landing camera dip
 * Physics:
 *  - Ground acceleration, friction, counter-strafing, air-control, coyote time & jump buffer
 *  - Smooth ramp sticking, step-up ledges, and ceiling collision checks
 *  - Dynamic movement/airborne spread reflected live on crosshair + progressive spray recoil & recovery
 *  - Procedural sand footstep audio synchronized to stride cycle
 */

(function () {
  'use strict';

  if (typeof THREE === 'undefined') {
    const errBox = document.getElementById('engine-error');
    if (errBox) errBox.classList.remove('hidden');
    return;
  }

  // ============================================================================
  // 1. CONSTANTS & TUNING
  // ============================================================================
  const ARENA_HALF = 26;
  const PLAYER_RADIUS = 0.48;
  const PLAYER_EYE_HEIGHT = 1.62;
  const PLAYER_HEIGHT = 1.92;
  const GRAVITY = 23.0;
  const JUMP_VELOCITY = 8.6;
  const MAX_SPEED = 7.6;
  const GROUND_ACCEL = 52.0;
  const GROUND_FRICTION = 11.5;
  const AIR_ACCEL = 14.0;
  const TURN_SPEED = 2.45;
  const FIRE_INTERVAL = 0.104;
  const RELOAD_DURATION = 1.55;
  const MAG_SIZE = 30;
  const RESERVE_MAX = 90;
  const ROUNDS_TO_WIN = 3;
  const BASE_FOV = 72;
  const ADS_FOV = 50;

  const TEAMS = {
    1: {
      id: 1,
      name: 'CT BLUE',
      short: 'P1',
      colorHex: 0x3b82f6,
      darkHex: 0x1e3a8a,
      cssColor: '#38BDF8',
      spawn: new THREE.Vector3(-18.5, 0, 18.5),
      spawnYaw: -Math.PI * 0.25
    },
    2: {
      id: 2,
      name: 'T ORANGE',
      short: 'P2',
      colorHex: 0xf97316,
      darkHex: 0x9a3412,
      cssColor: '#FB923C',
      spawn: new THREE.Vector3(18.5, 0, -18.5),
      spawnYaw: Math.PI * 0.75
    }
  };

  // ============================================================================
  // 2. PROCEDURAL WEB AUDIO ENGINE (SHOTS, RELOAD, HITS, FOOTSTEPS, CHIMES)
  // ============================================================================
  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.noiseBuffer = null;
    }

    unlock() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.noiseBuffer = this._createNoiseBuffer();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }

    setMuted(muted) {
      this.muted = muted;
    }

    _createNoiseBuffer() {
      const length = this.ctx.sampleRate * 0.45;
      const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      return buffer;
    }

    _panDest(pan) {
      if (!this.ctx.createStereoPanner) return this.ctx.destination;
      const panner = this.ctx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-0.85, Math.min(0.85, pan)), this.ctx.currentTime);
      panner.connect(this.ctx.destination);
      return panner;
    }

    playGunshot(pan = 0) {
      if (this.muted || !this.ctx || !this.noiseBuffer) return;
      const now = this.ctx.currentTime;
      const dest = this._panDest(pan);

      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1550, now);
      filter.frequency.exponentialRampToValueAtTime(340, now + 0.12);
      filter.Q.value = 0.85;

      const noiseGain = this.ctx.createGain();
      noiseGain.gain.setValueAtTime(0.32, now);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

      noise.connect(filter);
      filter.connect(noiseGain);
      noiseGain.connect(dest);
      noise.start(now);
      noise.stop(now + 0.15);

      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(180, now);
      osc.frequency.exponentialRampToValueAtTime(44, now + 0.09);
      const oscGain = this.ctx.createGain();
      oscGain.gain.setValueAtTime(0.28, now);
      oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
      osc.connect(oscGain);
      oscGain.connect(dest);
      osc.start(now);
      osc.stop(now + 0.1);
    }

    playFootstep(pan = 0, isLand = false) {
      if (this.muted || !this.ctx || !this.noiseBuffer) return;
      const now = this.ctx.currentTime;
      const dest = this._panDest(pan);

      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(isLand ? 420 : 320, now);

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(isLand ? 0.12 : 0.048, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (isLand ? 0.1 : 0.065));

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(dest);
      noise.start(now);
      noise.stop(now + 0.11);
    }

    playReload() {
      if (this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      [0, 0.45, 1.15].forEach((offset, idx) => {
        const freqs = [520, 420, 760];
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(freqs[idx], now + offset);
        osc.frequency.exponentialRampToValueAtTime(freqs[idx] * 0.6, now + offset + 0.05);
        gain.gain.setValueAtTime(0.08, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.06);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.07);
      });
    }

    playDryFire() {
      if (this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(980, now);
      gain.gain.setValueAtTime(0.07, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.035);
    }

    playHit(isHeadshot = false) {
      if (this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = isHeadshot ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(isHeadshot ? 1520 : 890, now);
      osc.frequency.exponentialRampToValueAtTime(isHeadshot ? 1980 : 540, now + 0.07);
      gain.gain.setValueAtTime(isHeadshot ? 0.18 : 0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.09);
    }

    playRoundWin(isMatchWin = false) {
      if (this.muted || !this.ctx) return;
      const now = this.ctx.currentTime;
      const notes = isMatchWin ? [523.25, 659.25, 783.99, 1046.5] : [440, 554.37, 659.25];
      notes.forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        const t = now + i * 0.11;
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.14, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(t);
        osc.stop(t + 0.34);
      });
    }
  }

  // ============================================================================
  // 3. PROCEDURAL ALBEDO + BUMP TEXTURES (PBR SURFACE RELIEF)
  // ============================================================================
  function makeCanvasTexture(size, drawFn, repeatX = 1, repeatY = 1, isColor = true) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    drawFn(ctx, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  function createTextures() {
    // Sand & Cobblestone Ground + matching Bump (rich warm desert tone with visible stone joints)
    const sand = makeCanvasTexture(512, (ctx, s) => {
      ctx.fillStyle = '#8d683d';
      ctx.fillRect(0, 0, s, s);
      const tile = 64;
      for (let y = 0; y < s; y += tile) {
        const rowShift = ((y / tile) % 2) * (tile / 2);
        for (let x = -tile; x < s + tile; x += tile) {
          const jitter = (Math.random() - 0.5) * 18;
          const r = Math.round(186 + jitter);
          const g = Math.round(142 + jitter * 0.85);
          const b = Math.round(90 + jitter * 0.65);
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
          ctx.fillRect(x + rowShift + 2, y + 2, tile - 4, tile - 4);
          ctx.fillStyle = 'rgba(214, 172, 118, 0.18)';
          ctx.fillRect(x + rowShift + 3, y + 3, tile - 6, 3);
        }
      }
      for (let i = 0; i < 24; i++) {
        ctx.fillStyle = 'rgba(196, 152, 98, 0.24)';
        ctx.fillRect(0, Math.random() * s, s, 6 + Math.random() * 10);
      }
      for (let i = 0; i < 1400; i++) {
        ctx.fillStyle = Math.random() > 0.42 ? 'rgba(92, 63, 33, 0.34)' : 'rgba(222, 182, 128, 0.24)';
        ctx.fillRect(Math.random() * s, Math.random() * s, 3, 3);
      }
    }, 16, 16, true);

    const sandBump = makeCanvasTexture(256, (ctx, s) => {
      ctx.fillStyle = '#929292';
      ctx.fillRect(0, 0, s, s);
      const tile = 32;
      ctx.strokeStyle = '#242424';
      ctx.lineWidth = 2;
      for (let y = 0; y < s; y += tile) {
        const rowShift = ((y / tile) % 2) * (tile / 2);
        for (let x = -tile; x < s + tile; x += tile) {
          ctx.strokeRect(x + rowShift, y, tile, tile);
        }
      }
      for (let i = 0; i < 750; i++) {
        const g = 85 + Math.floor(Math.random() * 115);
        ctx.fillStyle = `rgb(${g},${g},${g})`;
        ctx.fillRect(Math.random() * s, Math.random() * s, 3, 3);
      }
    }, 16, 16, false);

    // Sandstone Masonry + matching Bump
    const sandstone = makeCanvasTexture(512, (ctx, s) => {
      ctx.fillStyle = '#ba9262';
      ctx.fillRect(0, 0, s, s);
      const rows = 8;
      const rowH = s / rows;
      for (let r = 0; r < rows; r++) {
        const offset = (r % 2) * 44;
        for (let c = -1; c < 5; c++) {
          const x = c * 112 + offset;
          const y = r * rowH;
          const shade = (Math.random() - 0.5) * 20;
          ctx.fillStyle = `rgb(${Math.round(192 + shade)}, ${Math.round(154 + shade)}, ${Math.round(108 + shade)})`;
          ctx.fillRect(x + 2, y + 2, 108, rowH - 4);
        }
      }
      for (let by = s * 0.6; by < s * 0.92; by += 18) {
        for (let bx = 30; bx < s * 0.45; bx += 38) {
          if (Math.random() > 0.35) {
            ctx.fillStyle = 'rgba(138, 84, 50, 0.45)';
            ctx.fillRect(bx + ((by / 18) % 2) * 16, by, 32, 13);
          }
        }
      }
      const grime = ctx.createLinearGradient(0, s * 0.65, 0, s);
      grime.addColorStop(0, 'rgba(84, 62, 38, 0)');
      grime.addColorStop(1, 'rgba(72, 52, 30, 0.44)');
      ctx.fillStyle = grime;
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 900; i++) {
        ctx.fillStyle = 'rgba(64, 46, 26, 0.16)';
        ctx.fillRect(Math.random() * s, Math.random() * s, 3, 3);
      }
    }, 2, 1, true);

    const sandstoneBump = makeCanvasTexture(256, (ctx, s) => {
      ctx.fillStyle = '#b4b4b4';
      ctx.fillRect(0, 0, s, s);
      const rows = 8;
      const rowH = s / rows;
      ctx.strokeStyle = '#383838';
      ctx.lineWidth = 2;
      for (let r = 0; r < rows; r++) {
        const offset = (r % 2) * 22;
        for (let c = -1; c < 5; c++) {
          ctx.strokeRect(c * 56 + offset, r * rowH, 56, rowH);
        }
      }
      for (let i = 0; i < 600; i++) {
        const g = 120 + Math.floor(Math.random() * 80);
        ctx.fillStyle = `rgb(${g},${g},${g})`;
        ctx.fillRect(Math.random() * s, Math.random() * s, 3, 3);
      }
    }, 2, 1, false);

    // Concrete Trim
    const concrete = makeCanvasTexture(256, (ctx, s) => {
      ctx.fillStyle = '#9c9283';
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 550; i++) {
        const v = 126 + Math.floor(Math.random() * 44);
        ctx.fillStyle = `rgba(${v},${v - 5},${v - 12},0.34)`;
        ctx.fillRect(Math.random() * s, Math.random() * s, 4, 4);
      }
      ctx.strokeStyle = 'rgba(58, 52, 46, 0.32)';
      ctx.lineWidth = 3;
      ctx.strokeRect(2, 2, s - 4, s - 4);
    }, 1, 1, true);

    // Timber Crates + Bump
    const crate = makeCanvasTexture(512, (ctx, s) => {
      ctx.fillStyle = '#8b5a2f';
      ctx.fillRect(0, 0, s, s);
      for (let y = 0; y < s; y += 48) {
        const tone = (Math.random() - 0.5) * 18;
        ctx.fillStyle = `rgb(${144 + tone}, ${95 + tone}, ${50 + tone})`;
        ctx.fillRect(0, y, s, 46);
        for (let g = 0; g < 8; g++) {
          ctx.fillStyle = 'rgba(56, 32, 12, 0.14)';
          ctx.fillRect(0, y + Math.random() * 42, s, 2);
        }
        ctx.strokeStyle = 'rgba(42, 24, 9, 0.65)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(s, y);
        ctx.stroke();
      }
      ctx.strokeStyle = '#603b1b';
      ctx.lineWidth = 42;
      ctx.strokeRect(21, 21, s - 42, s - 42);
      ctx.lineWidth = 34;
      ctx.beginPath();
      ctx.moveTo(32, 32);
      ctx.lineTo(s - 32, s - 32);
      ctx.stroke();
      ctx.fillStyle = '#2d3138';
      const b = 34;
      [[0, 0], [s - b, 0], [0, s - b], [s - b, s - b]].forEach(([bx, by]) => ctx.fillRect(bx, by, b, b));
    }, 1, 1, true);

    const crateBump = makeCanvasTexture(256, (ctx, s) => {
      ctx.fillStyle = '#9a9a9a';
      ctx.fillRect(0, 0, s, s);
      for (let y = 0; y < s; y += 24) {
        ctx.strokeStyle = '#222222';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(s, y);
        ctx.stroke();
      }
      ctx.strokeStyle = '#e2e2e2';
      ctx.lineWidth = 20;
      ctx.strokeRect(10, 10, s - 20, s - 20);
      ctx.lineWidth = 16;
      ctx.beginPath();
      ctx.moveTo(16, 16);
      ctx.lineTo(s - 16, s - 16);
      ctx.stroke();
    }, 1, 1, false);

    // Corrugated Tin + Ribbed Barrel
    const tin = makeCanvasTexture(256, (ctx, s) => {
      ctx.fillStyle = '#6b5f52';
      ctx.fillRect(0, 0, s, s);
      for (let x = 0; x < s; x += 16) {
        ctx.fillStyle = x % 32 === 0 ? 'rgba(35, 30, 26, 0.45)' : 'rgba(215, 195, 170, 0.2)';
        ctx.fillRect(x, 0, 8, s);
      }
      for (let i = 0; i < 45; i++) {
        ctx.fillStyle = 'rgba(138, 68, 32, 0.25)';
        ctx.fillRect(Math.random() * s, Math.random() * s, 22, 14);
      }
    }, 2, 1, true);

    const barrel = makeCanvasTexture(256, (ctx, s) => {
      ctx.fillStyle = '#475569';
      ctx.fillRect(0, 0, s, s);
      [s * 0.28, s * 0.72].forEach((ry) => {
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(0, ry - 6, s, 12);
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(0, ry - 2, s, 3);
      });
      for (let i = 0; i < 60; i++) {
        ctx.fillStyle = 'rgba(148, 82, 42, 0.26)';
        ctx.fillRect(Math.random() * s, Math.random() * s, 18, 8);
      }
    }, 1, 1, true);

    const ctSleeve = makeCanvasTexture(256, (ctx, s) => {
      ctx.fillStyle = '#1e3a8a';
      ctx.fillRect(0, 0, s, s);
      const colors = ['#1d4ed8', '#3b82f6', '#0f172a', '#60a5fa'];
      for (let i = 0; i < 180; i++) {
        ctx.fillStyle = colors[i % colors.length];
        ctx.fillRect(Math.random() * s, Math.random() * s, 18 + Math.random() * 24, 12 + Math.random() * 18);
      }
    }, 1, 1, true);

    const tSleeve = makeCanvasTexture(256, (ctx, s) => {
      ctx.fillStyle = '#9a3412';
      ctx.fillRect(0, 0, s, s);
      const colors = ['#c2410c', '#ea580c', '#7c2d12', '#fb923c'];
      for (let i = 0; i < 160; i++) {
        ctx.fillStyle = colors[i % colors.length];
        ctx.fillRect(Math.random() * s, Math.random() * s, 20 + Math.random() * 24, 12 + Math.random() * 18);
      }
    }, 1, 1, true);

    // AK-47 Varnished Laminated Wood Grain + Bump
    const akWood = makeCanvasTexture(256, (ctx, s) => {
      ctx.fillStyle = '#7c3f1c';
      ctx.fillRect(0, 0, s, s);
      for (let y = 0; y < s; y += 3) {
        const wave = Math.sin(y * 0.14) * 16 + (Math.random() - 0.5) * 10;
        const r = Math.min(255, Math.max(40, Math.round(134 + wave)));
        const g = Math.min(255, Math.max(20, Math.round(68 + wave * 0.58)));
        const b = Math.min(255, Math.max(10, Math.round(28 + wave * 0.3)));
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(0, y, s, 3);
      }
      for (let i = 0; i < 42; i++) {
        ctx.strokeStyle = i % 2 === 0 ? 'rgba(54, 22, 8, 0.34)' : 'rgba(184, 108, 52, 0.22)';
        ctx.lineWidth = 1 + Math.random() * 2;
        ctx.beginPath();
        const sy = Math.random() * s;
        ctx.moveTo(0, sy);
        ctx.bezierCurveTo(s * 0.33, sy + (Math.random() - 0.5) * 24, s * 0.66, sy + (Math.random() - 0.5) * 24, s, sy);
        ctx.stroke();
      }
    }, 1, 1, true);

    const akWoodBump = makeCanvasTexture(128, (ctx, s) => {
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, s, s);
      for (let y = 0; y < s; y += 2) {
        const v = Math.round(112 + Math.sin(y * 0.22) * 24 + (Math.random() - 0.5) * 16);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(0, y, s, 2);
      }
    }, 1, 1, false);

    return { sand, sandBump, sandstone, sandstoneBump, concrete, crate, crateBump, tin, barrel, ctSleeve, tSleeve, akWood, akWoodBump };
  }

  // ============================================================================
  // 4. DUST COMPOUND ARENA (PBR RELIEF, ARCHES, SANDBAGS, BANNERS, CEILINGS)
  // ============================================================================
  class DustArena {
    constructor(scene, textures) {
      this.scene = scene;
      this.textures = textures;
      this.colliders = [];
      this.ramps = [];
      this._build();
    }

    _addBox(w, h, d, x, y, z, material, isFloorable = true, addCollider = true) {
      const geo = new THREE.BoxGeometry(w, h, d);
      const mesh = new THREE.Mesh(geo, material);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);

      if (addCollider) {
        const box = new THREE.Box3().setFromCenterAndSize(
          new THREE.Vector3(x, y, z),
          new THREE.Vector3(w, h, d)
        );
        this.colliders.push({ box, mesh, isFloorable });
      }
      return mesh;
    }

    _addBarrel(x, z, material, radius = 0.44, height = 1.18) {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 18), material);
      mesh.position.set(x, height / 2, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);

      const box = new THREE.Box3().setFromCenterAndSize(
        new THREE.Vector3(x, height / 2, z),
        new THREE.Vector3(radius * 1.9, height, radius * 1.9)
      );
      this.colliders.push({ box, mesh, isFloorable: true });
    }

    _addSandbagRow(cx, cz, count, axis, matBag) {
      const group = new THREE.Group();
      for (let i = 0; i < count; i++) {
        const offset = (i - (count - 1) / 2) * 0.72;
        for (let row = 0; row < 2; row++) {
          const bag = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.3, 0.44), matBag);
          const stagger = row * 0.18;
          if (axis === 'x') {
            bag.position.set(cx + offset + stagger, 0.15 + row * 0.28, cz);
          } else {
            bag.rotation.y = Math.PI / 2;
            bag.position.set(cx, 0.15 + row * 0.28, cz + offset + stagger);
          }
          bag.castShadow = true;
          bag.receiveShadow = true;
          group.add(bag);
        }
      }
      this.scene.add(group);
      const len = count * 0.76;
      const w = axis === 'x' ? len : 0.6;
      const d = axis === 'x' ? 0.6 : len;
      const box = new THREE.Box3().setFromCenterAndSize(
        new THREE.Vector3(cx, 0.3, cz),
        new THREE.Vector3(w, 0.6, d)
      );
      this.colliders.push({ box, mesh: group, isFloorable: true });
    }

    _addArchwayWall(cx, cz, spanW, wallH, thickness, axis, matWall, matTrim) {
      const archW = 3.4;
      const archSpringY = 2.6;
      const archRadius = archW / 2;
      const sideW = (spanW - archW) / 2;

      const placeSegment = (lx, ly, lz, w, h, d, mat) => {
        if (axis === 'x') {
          this._addBox(w, h, d, cx + lx, ly, cz + lz, mat, false);
        } else {
          this._addBox(d, h, w, cx + lz, ly, cz + lx, mat, false);
        }
      };

      placeSegment(-(archW / 2 + sideW / 2), wallH / 2, 0, sideW, wallH, thickness, matWall);
      placeSegment(archW / 2 + sideW / 2, wallH / 2, 0, sideW, wallH, thickness, matWall);

      const topY = archSpringY + archRadius;
      const lintelH = wallH - topY;
      if (lintelH > 0.2) {
        placeSegment(0, topY + lintelH / 2, 0, archW, lintelH, thickness, matWall);
      }

      const steps = 6;
      for (let i = 0; i < steps; i++) {
        const a0 = (i / steps) * Math.PI;
        const ax = Math.cos(a0) * (archRadius - 0.12);
        const ay = archSpringY + Math.sin(a0) * (archRadius - 0.12);
        const block = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.45, thickness + 0.08), matTrim);
        if (axis === 'x') {
          block.position.set(cx + ax, ay, cz);
        } else {
          block.rotation.y = Math.PI / 2;
          block.position.set(cx, ay, cz + ax);
        }
        block.castShadow = true;
        block.receiveShadow = true;
        this.scene.add(block);
      }

      const merlonCount = Math.max(2, Math.floor(spanW / 2.2));
      for (let i = 0; i < merlonCount; i++) {
        const mx = -spanW / 2 + 0.8 + i * ((spanW - 1.6) / Math.max(1, merlonCount - 1));
        const merlon = new THREE.Mesh(
          new THREE.BoxGeometry(axis === 'x' ? 0.95 : thickness * 0.9, 0.72, axis === 'x' ? thickness * 0.9 : 0.95),
          matTrim
        );
        merlon.position.set(axis === 'x' ? cx + mx : cx, wallH + 0.36, axis === 'x' ? cz : cz + mx);
        merlon.castShadow = true;
        merlon.receiveShadow = true;
        this.scene.add(merlon);
      }
    }

    _addSlattedAwning(cx, y, cz, w, d, matWood, matTin) {
      const beamCount = 5;
      for (let i = 0; i < beamCount; i++) {
        const bz = cz - d / 2 + (i / (beamCount - 1)) * d;
        const beam = new THREE.Mesh(new THREE.BoxGeometry(w, 0.16, 0.18), matWood);
        beam.position.set(cx, y, bz);
        beam.castShadow = true;
        this.scene.add(beam);
      }
      const tinSheet = new THREE.Mesh(new THREE.BoxGeometry(w * 0.62, 0.08, d * 0.85), matTin);
      tinSheet.position.set(cx - w * 0.14, y + 0.1, cz);
      tinSheet.rotation.z = -0.06;
      tinSheet.castShadow = true;
      tinSheet.receiveShadow = true;
      this.scene.add(tinSheet);
    }

    _addRamp(w, h, d, x, z, axis, dir, material) {
      const shape = new THREE.Shape();
      if (axis === 'z') {
        if (dir > 0) {
          shape.moveTo(-d / 2, 0);
          shape.lineTo(d / 2, h);
          shape.lineTo(d / 2, 0);
        } else {
          shape.moveTo(-d / 2, 0);
          shape.lineTo(-d / 2, h);
          shape.lineTo(d / 2, 0);
        }
      } else {
        if (dir > 0) {
          shape.moveTo(-w / 2, 0);
          shape.lineTo(w / 2, h);
          shape.lineTo(w / 2, 0);
        } else {
          shape.moveTo(-w / 2, 0);
          shape.lineTo(-w / 2, h);
          shape.lineTo(w / 2, 0);
        }
      }
      shape.closePath();

      const extrudeDepth = axis === 'z' ? w : d;
      const geo = new THREE.ExtrudeGeometry(shape, { depth: extrudeDepth, bevelEnabled: false });
      geo.translate(0, 0, -extrudeDepth / 2);
      if (axis === 'z') geo.rotateY(-Math.PI / 2);

      const mesh = new THREE.Mesh(geo, material);
      mesh.position.set(x, 0, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);

      this.ramps.push({
        minX: x - w / 2,
        maxX: x + w / 2,
        minZ: z - d / 2,
        maxZ: z + d / 2,
        height: h,
        axis,
        dir
      });
    }

    _addOverheadWire(p1, p2) {
      const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
      mid.y -= 0.75;
      const curve = new THREE.QuadraticBezierCurve3(p1, mid, p2);
      const geo = new THREE.TubeGeometry(curve, 12, 0.025, 5, false);
      this.scene.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x1e1b18 })));
    }

    _build() {
      const matSand = new THREE.MeshStandardMaterial({
        map: this.textures.sand,
        bumpMap: this.textures.sandBump,
        bumpScale: 0.14,
        roughness: 1.0,
        metalness: 0.0
      });
      const matWall = new THREE.MeshStandardMaterial({
        map: this.textures.sandstone,
        bumpMap: this.textures.sandstoneBump,
        bumpScale: 0.1,
        roughness: 0.94,
        metalness: 0.0
      });
      const matTrim = new THREE.MeshStandardMaterial({
        map: this.textures.concrete,
        bumpMap: this.textures.sandBump,
        bumpScale: 0.05,
        roughness: 0.9,
        metalness: 0.02
      });
      const matCrate = new THREE.MeshStandardMaterial({
        map: this.textures.crate,
        bumpMap: this.textures.crateBump,
        bumpScale: 0.08,
        roughness: 0.74,
        metalness: 0.1
      });
      const matTin = new THREE.MeshStandardMaterial({ map: this.textures.tin, roughness: 0.58, metalness: 0.42 });
      const matBarrel = new THREE.MeshStandardMaterial({ map: this.textures.barrel, roughness: 0.46, metalness: 0.64 });
      const matWoodBeam = new THREE.MeshStandardMaterial({ color: 0x5c3c20, roughness: 0.88 });
      const matSandbag = new THREE.MeshStandardMaterial({ color: 0xb99d74, roughness: 0.94 });

      // Skybox Dome with Golden Sun Glow
      const skyTex = makeCanvasTexture(512, (ctx, s) => {
        const grad = ctx.createLinearGradient(0, 0, 0, s);
        grad.addColorStop(0.0, '#2462a6');
        grad.addColorStop(0.44, '#7bb8e3');
        grad.addColorStop(0.73, '#f2d9b4');
        grad.addColorStop(1.0, '#dfbe8f');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, s, s);

        const sunGlow = ctx.createRadialGradient(s * 0.72, s * 0.34, 8, s * 0.72, s * 0.34, 125);
        sunGlow.addColorStop(0, 'rgba(255, 252, 232, 0.95)');
        sunGlow.addColorStop(0.28, 'rgba(255, 232, 175, 0.42)');
        sunGlow.addColorStop(1, 'rgba(255, 232, 175, 0)');
        ctx.fillStyle = sunGlow;
        ctx.fillRect(0, 0, s, s);
      }, 1, 1, true);
      this.scene.add(
        new THREE.Mesh(
          new THREE.SphereGeometry(185, 24, 16),
          new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false })
        )
      );

      // Ground
      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(ARENA_HALF * 2.2, ARENA_HALF * 2.2, 8, 8),
        matSand
      );
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      this.scene.add(ground);

      // Outer Compound Fortress Walls
      const wallH = 6.8;
      const wallT = 1.6;
      const span = ARENA_HALF * 2 + wallT;
      this._addBox(span, wallH, wallT, 0, wallH / 2, -ARENA_HALF - wallT / 2, matWall, false);
      this._addBox(span, wallH, wallT, 0, wallH / 2, ARENA_HALF + wallT / 2, matWall, false);
      this._addBox(wallT, wallH, span, -ARENA_HALF - wallT / 2, wallH / 2, 0, matWall, false);
      this._addBox(wallT, wallH, span, ARENA_HALF + wallT / 2, wallH / 2, 0, matWall, false);

      // Watchtowers & Skyline
      [[-22, -23, 9.8], [21, 22, 10.2], [-23, 6, 8.6], [23, -6, 9.0]].forEach(([tx, tz, th]) => {
        this._addBox(4.8, th, 4.8, tx, th / 2, tz, matWall, false, false);
        this._addBox(5.2, 0.5, 5.2, tx, th + 0.25, tz, matTrim, false, false);
      });

      // Central Elevated Bridge Platform + Ramps
      const platH = 1.75;
      this._addBox(7.2, platH, 7.2, 0, platH / 2, 0, matTrim, true);
      this._addRamp(5.2, platH, 4.4, -6.2, 0, 'x', 1, matTrim);
      this._addRamp(5.2, platH, 4.4, 6.2, 0, 'x', -1, matTrim);
      this._addBox(3.4, 1.05, 0.55, 0, platH + 0.525, -3.2, matWall, true);
      this._addBox(3.4, 1.05, 0.55, 0, platH + 0.525, 3.2, matWall, true);
      this._addBox(1.55, 1.35, 1.55, 0, platH + 0.675, 0, matCrate, true);

      // Sandstone Archways + Battlements
      this._addArchwayWall(-13.5, -9.5, 11.0, 5.2, 1.4, 'x', matWall, matTrim);
      this._addArchwayWall(13.5, 9.5, 11.0, 5.2, 1.4, 'x', matWall, matTrim);
      this._addArchwayWall(-8.5, -15.5, 9.2, 5.2, 1.4, 'z', matWall, matTrim);
      this._addArchwayWall(8.5, 15.5, 9.2, 5.2, 1.4, 'z', matWall, matTrim);

      // Slatted Desert Awnings
      this._addSlattedAwning(-15.5, 4.2, 14.8, 6.2, 5.2, matWoodBeam, matTin);
      this._addSlattedAwning(15.5, 4.2, -14.8, 6.2, 5.2, matWoodBeam, matTin);

      // Tactical Mid & Spawn Cover Walls
      this._addBox(1.6, 3.8, 7.2, -4.5, 1.9, -15.5, matWall, false);
      this._addBox(1.6, 3.8, 7.2, 4.5, 1.9, 15.5, matWall, false);
      this._addBox(6.8, 3.4, 1.3, -15.5, 1.7, 12.2, matWall, false);
      this._addBox(1.3, 3.4, 5.2, -12.0, 1.7, 17.5, matWall, false);
      this._addBox(6.8, 3.4, 1.3, 15.5, 1.7, -12.2, matWall, false);
      this._addBox(1.3, 3.4, 5.2, 12.0, 1.7, -17.5, matWall, false);

      // Sandbag Barricades (waist-high crouch/shoot cover)
      this._addSandbagRow(-7.0, 7.5, 4, 'x', matSandbag);
      this._addSandbagRow(7.0, -7.5, 4, 'x', matSandbag);

      // Wooden Supply Crates
      [
        { w: 1.8, h: 1.5, d: 1.8, x: -11.5, z: 2.8 },
        { w: 1.6, h: 2.6, d: 1.6, x: -13.2, z: 2.5 },
        { w: 1.8, h: 1.5, d: 1.8, x: 11.5, z: -2.8 },
        { w: 1.6, h: 2.6, d: 1.6, x: 13.2, z: -2.5 },
        { w: 2.1, h: 1.45, d: 2.1, x: -17.5, z: -16.5 },
        { w: 1.5, h: 2.4, d: 1.5, x: -19.2, z: -16.2 },
        { w: 1.7, h: 1.4, d: 1.7, x: -15.0, z: -3.8 },
        { w: 2.1, h: 1.45, d: 2.1, x: 17.5, z: 16.5 },
        { w: 1.5, h: 2.4, d: 1.5, x: 19.2, z: 16.2 },
        { w: 1.7, h: 1.4, d: 1.7, x: 15.0, z: 3.8 },
        { w: 1.8, h: 1.3, d: 1.8, x: -20.5, z: 14.0 },
        { w: 1.8, h: 1.3, d: 1.8, x: 20.5, z: -14.0 },
        { w: 2.2, h: 1.25, d: 1.4, x: 1.5, z: -10.5 },
        { w: 2.2, h: 1.25, d: 1.4, x: -1.5, z: 10.5 }
      ].forEach((c) => this._addBox(c.w, c.h, c.d, c.x, c.h / 2, c.z, matCrate, true));

      // Ribbed Metal Barrels
      [
        [-10.2, -7.2],
        [-11.2, -7.6],
        [10.2, 7.2],
        [11.2, 7.6],
        [-5.2, 5.2],
        [5.2, -5.2],
        [-17.2, 11.4],
        [17.2, -11.4]
      ].forEach(([bx, bz]) => this._addBarrel(bx, bz, matBarrel));

      // Overhead Wires
      this._addOverheadWire(new THREE.Vector3(-22, 6.6, -21), new THREE.Vector3(-8.5, 5.1, -13.5));
      this._addOverheadWire(new THREE.Vector3(-8.5, 5.1, -13.5), new THREE.Vector3(13.5, 5.1, 9.5));
      this._addOverheadWire(new THREE.Vector3(21, 6.6, 21), new THREE.Vector3(8.5, 5.1, 13.5));

      // Floating Golden Dust Motes
      const moteCount = 180;
      const moteGeo = new THREE.BufferGeometry();
      const motePos = new Float32Array(moteCount * 3);
      for (let i = 0; i < moteCount; i++) {
        motePos[i * 3] = (Math.random() - 0.5) * 44;
        motePos[i * 3 + 1] = 0.6 + Math.random() * 5.5;
        motePos[i * 3 + 2] = (Math.random() - 0.5) * 44;
      }
      moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
      this.motes = new THREE.Points(
        moteGeo,
        new THREE.PointsMaterial({ color: 0xfde68a, size: 0.08, transparent: true, opacity: 0.45 })
      );
      this.scene.add(this.motes);

      this._addSpawnMarker(TEAMS[1].spawn.x, TEAMS[1].spawn.z, TEAMS[1].colorHex);
      this._addSpawnMarker(TEAMS[2].spawn.x, TEAMS[2].spawn.z, TEAMS[2].colorHex);
    }

    _addSpawnMarker(x, z, colorHex) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(1.4, 1.8, 24),
        new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide, transparent: true, opacity: 0.35 })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(x, 0.03, z);
      this.scene.add(ring);
    }

    getFloorHeightAt(x, z, footY) {
      let maxFloor = 0;
      for (const r of this.ramps) {
        if (x >= r.minX - 0.25 && x <= r.maxX + 0.25 && z >= r.minZ - 0.25 && z <= r.maxZ + 0.25) {
          let t = r.axis === 'x' ? (x - r.minX) / (r.maxX - r.minX) : (z - r.minZ) / (r.maxZ - r.minZ);
          if (r.dir < 0) t = 1 - t;
          t = Math.max(0, Math.min(1, t));
          const rampY = t * r.height;
          if (rampY <= footY + 0.58 && rampY > maxFloor) maxFloor = rampY;
        }
      }
      for (const col of this.colliders) {
        if (!col.isFloorable) continue;
        const b = col.box;
        if (
          x + PLAYER_RADIUS * 0.65 > b.min.x &&
          x - PLAYER_RADIUS * 0.65 < b.max.x &&
          z + PLAYER_RADIUS * 0.65 > b.min.z &&
          z - PLAYER_RADIUS * 0.65 < b.max.z
        ) {
          if (b.max.y <= footY + 0.48 && b.max.y > maxFloor) maxFloor = b.max.y;
        }
      }
      return maxFloor;
    }

    getCeilingHeightAt(x, z, footY) {
      let minCeiling = Infinity;
      for (const col of this.colliders) {
        const b = col.box;
        if (
          x + PLAYER_RADIUS * 0.5 > b.min.x &&
          x - PLAYER_RADIUS * 0.5 < b.max.x &&
          z + PLAYER_RADIUS * 0.5 > b.min.z &&
          z - PLAYER_RADIUS * 0.5 < b.max.z
        ) {
          if (b.min.y >= footY + 1.0 && b.min.y < minCeiling) {
            minCeiling = b.min.y;
          }
        }
      }
      return minCeiling;
    }

    resolveHorizontalCollision(pos, footY) {
      pos.x = Math.max(-ARENA_HALF + PLAYER_RADIUS, Math.min(ARENA_HALF - PLAYER_RADIUS, pos.x));
      pos.z = Math.max(-ARENA_HALF + PLAYER_RADIUS, Math.min(ARENA_HALF - PLAYER_RADIUS, pos.z));

      for (const col of this.colliders) {
        const b = col.box;
        if (footY >= b.max.y - 0.22 || footY + PLAYER_HEIGHT <= b.min.y) continue;

        const closestX = Math.max(b.min.x, Math.min(pos.x, b.max.x));
        const closestZ = Math.max(b.min.z, Math.min(pos.z, b.max.z));
        const dx = pos.x - closestX;
        const dz = pos.z - closestZ;
        const distSq = dx * dx + dz * dz;

        if (distSq < PLAYER_RADIUS * PLAYER_RADIUS) {
          const dist = Math.sqrt(distSq);
          if (dist > 0.0001) {
            const push = PLAYER_RADIUS - dist;
            pos.x += (dx / dist) * push;
            pos.z += (dz / dist) * push;
          } else {
            const overlapX = Math.min(Math.abs(pos.x - b.min.x), Math.abs(b.max.x - pos.x));
            const overlapZ = Math.min(Math.abs(pos.z - b.min.z), Math.abs(b.max.z - pos.z));
            if (overlapX < overlapZ) {
              pos.x = pos.x < (b.min.x + b.max.x) / 2 ? b.min.x - PLAYER_RADIUS : b.max.x + PLAYER_RADIUS;
            } else {
              pos.z = pos.z < (b.min.z + b.max.z) / 2 ? b.min.z - PLAYER_RADIUS : b.max.z + PLAYER_RADIUS;
            }
          }
        }
      }
    }

    raycastWalls(ray) {
      let minDist = Infinity;
      let hitPoint = null;
      let hitNormal = null;
      const target = new THREE.Vector3();

      for (const col of this.colliders) {
        const hit = ray.intersectBox(col.box, target);
        if (hit) {
          const d = ray.origin.distanceTo(hit);
          if (d < minDist) {
            minDist = d;
            hitPoint = hit.clone();
            // Compute axis-aligned box face normal for impact decals & sparks
            const eps = 0.015;
            const b = col.box;
            if (Math.abs(hit.x - b.min.x) < eps) hitNormal = new THREE.Vector3(-1, 0, 0);
            else if (Math.abs(hit.x - b.max.x) < eps) hitNormal = new THREE.Vector3(1, 0, 0);
            else if (Math.abs(hit.y - b.min.y) < eps) hitNormal = new THREE.Vector3(0, -1, 0);
            else if (Math.abs(hit.y - b.max.y) < eps) hitNormal = new THREE.Vector3(0, 1, 0);
            else if (Math.abs(hit.z - b.min.z) < eps) hitNormal = new THREE.Vector3(0, 0, -1);
            else hitNormal = new THREE.Vector3(0, 0, 1);
          }
        }
      }
      return { dist: minDist, point: hitPoint, normal: hitNormal };
    }
  }

  // ============================================================================
  // 5. DETAILED 3D AK-47 ASSAULT RIFLE & SOLDIER MODELS
  // ============================================================================
  function buildRifleMesh(accentHex, textures) {
    const gun = new THREE.Group();

    const darkMetal = new THREE.MeshStandardMaterial({ color: 0x1a1e24, roughness: 0.38, metalness: 0.84 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x2b323d, roughness: 0.3, metalness: 0.9 });
    const chromeSteel = new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.22, metalness: 0.94 });
    const woodMat = new THREE.MeshStandardMaterial({
      map: textures ? textures.akWood : null,
      bumpMap: textures ? textures.akWoodBump : null,
      bumpScale: 0.015,
      color: textures ? 0xffffff : 0x8b4513,
      roughness: 0.44,
      metalness: 0.06
    });
    const bakeliteMat = new THREE.MeshStandardMaterial({ color: 0x5c2818, roughness: 0.48, metalness: 0.08 });
    const accentMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.45, metalness: 0.25 });

    // Helper: extrude a 2D side profile (shapeX = forward -Z, shapeY = up +Y) centered on X
    const makeSideProfile = (shape, depth, material) => {
      const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 2 });
      geo.translate(0, 0, -depth / 2);
      geo.rotateY(Math.PI / 2);
      const mesh = new THREE.Mesh(geo, material);
      mesh.castShadow = true;
      return mesh;
    };

    // 1. Stamped Steel Receiver + Ribbed Dust Cover
    const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.068, 0.33), darkMetal);
    receiver.position.set(0, -0.002, 0.0);
    gun.add(receiver);

    // Side magwell dimples + selector lever
    [-1, 1].forEach((s) => {
      const sidePlate = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.022, 0.08), steelMat);
      sidePlate.position.set(s * 0.03, -0.012, -0.06);
      gun.add(sidePlate);
    });
    const selector = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.014, 0.14), steelMat);
    selector.position.set(0.032, 0.008, 0.055);
    selector.rotation.x = 0.08;
    gun.add(selector);

    // Arched Top Dust Cover with classic AKM transverse ribs
    const dustCover = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.03, 0.30, 12, 1, false, -Math.PI / 2, Math.PI), steelMat);
    dustCover.rotation.x = Math.PI / 2;
    dustCover.position.set(0, 0.03, 0.012);
    gun.add(dustCover);

    for (let i = 0; i < 4; i++) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.054, 0.008, 0.012), darkMetal);
      rib.position.set(0, 0.055, -0.05 + i * 0.048);
      gun.add(rib);
    }

    // Brushed Steel Bolt Carrier + Right-Side Charging Handle Knob
    const boltCarrier = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.02, 0.11), chromeSteel);
    boltCarrier.position.set(0.031, 0.022, -0.06);
    gun.add(boltCarrier);

    const chargingArm = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.009, 0.036, 8), chromeSteel);
    chargingArm.rotation.z = -Math.PI / 2 + 0.18;
    chargingArm.position.set(0.046, 0.024, -0.08);
    gun.add(chargingArm);

    // 2. Classic AK-47 Sloped Laminated Wood Buttstock + Steel Buttplate
    const stockShape = new THREE.Shape();
    stockShape.moveTo(-0.16, 0.03);
    stockShape.lineTo(-0.44, -0.015);
    stockShape.lineTo(-0.44, -0.135);
    stockShape.lineTo(-0.25, -0.065);
    stockShape.lineTo(-0.16, -0.034);
    stockShape.closePath();
    gun.add(makeSideProfile(stockShape, 0.044, woodMat));

    const buttPlate = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.125, 0.014), darkMetal);
    buttPlate.position.set(0, -0.075, 0.444);
    gun.add(buttPlate);

    // 3. Swept Checkered Pistol Grip + Trigger Guard + Curved Trigger
    const gripShape = new THREE.Shape();
    gripShape.moveTo(-0.085, -0.032);
    gripShape.lineTo(-0.142, -0.032);
    gripShape.lineTo(-0.182, -0.148);
    gripShape.lineTo(-0.126, -0.156);
    gripShape.closePath();
    gun.add(makeSideProfile(gripShape, 0.036, bakeliteMat));

    const triggerGuard = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.005, 0.075), darkMetal);
    triggerGuard.position.set(0, -0.072, 0.055);
    const triggerGuardFront = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.038, 0.006), darkMetal);
    triggerGuardFront.position.set(0, -0.054, 0.018);
    const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.028, 0.01), steelMat);
    trigger.position.set(0, -0.05, 0.055);
    trigger.rotation.x = 0.35;
    gun.add(triggerGuard, triggerGuardFront, trigger);

    // 4. Iconic Curved 7.62x39mm Steel "Banana" Magazine + Team Tape Band
    const magShape = new THREE.Shape();
    magShape.moveTo(0.02, -0.025);
    magShape.lineTo(0.108, -0.025);
    magShape.quadraticCurveTo(0.14, -0.145, 0.215, -0.255);
    magShape.lineTo(0.135, -0.282);
    magShape.quadraticCurveTo(0.065, -0.165, 0.02, -0.025);
    gun.add(makeSideProfile(magShape, 0.034, darkMetal));

    const magSpine = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.014, 0.075), steelMat);
    magSpine.position.set(0, -0.265, -0.175);
    magSpine.rotation.x = 0.34;
    gun.add(magSpine);

    const magTape = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.028, 0.088), accentMat);
    magTape.position.set(0, -0.21, -0.145);
    magTape.rotation.x = 0.36;
    gun.add(magTape);

    // 5. Rear Tangent Sight Block (Notched for clear ADS aiming)
    const rearBase = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.024, 0.06), darkMetal);
    rearBase.position.set(0, 0.046, -0.155);
    const rearLeft = new THREE.Mesh(new THREE.BoxGeometry(0.011, 0.015, 0.022), darkMetal);
    rearLeft.position.set(-0.011, 0.064, -0.14);
    const rearRight = new THREE.Mesh(new THREE.BoxGeometry(0.011, 0.015, 0.022), darkMetal);
    rearRight.position.set(0.011, 0.064, -0.14);
    gun.add(rearBase, rearLeft, rearRight);

    // 6. Two-Piece Wooden Handguard + Steel Ferrule + Angled 45° Gas Block
    const lowerWood = new THREE.Mesh(new THREE.BoxGeometry(0.054, 0.048, 0.21), woodMat);
    lowerWood.position.set(0, -0.008, -0.27);
    const lowerGripSwell = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.024, 0.19, 10), woodMat);
    lowerGripSwell.rotation.x = Math.PI / 2;
    lowerGripSwell.position.set(0, -0.024, -0.27);
    const upperWood = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.022, 0.195, 12), woodMat);
    upperWood.rotation.x = Math.PI / 2;
    upperWood.position.set(0, 0.036, -0.268);

    const handguardCap = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.056, 0.02), steelMat);
    handguardCap.position.set(0, 0.012, -0.372);
    gun.add(lowerWood, lowerGripSwell, upperWood, handguardCap);

    // 45-degree Gas Block linking upper gas tube to main barrel
    const gasBlock = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.054, 0.036), darkMetal);
    gasBlock.position.set(0, 0.026, -0.405);
    gasBlock.rotation.x = -0.68;
    gun.add(gasBlock);

    // 7. Exposed Rifled Steel Barrel + Under-Barrel Cleaning Rod
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.015, 0.34, 12), steelMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.014, -0.525);
    gun.add(barrel);

    const cleaningRod = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, 0.27, 8), chromeSteel);
    cleaningRod.rotation.x = Math.PI / 2;
    cleaningRod.position.set(0, -0.008, -0.49);
    gun.add(cleaningRod);

    // 8. Hooded Front Sight Post Tower + Slant-Cut AKM Muzzle Compensator
    const frontBase = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.044, 0.034), darkMetal);
    frontBase.position.set(0, 0.03, -0.625);
    const earL = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.026, 0.022), darkMetal);
    earL.position.set(-0.013, 0.058, -0.625);
    earL.rotation.z = 0.14;
    const earR = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.026, 0.022), darkMetal);
    earR.position.set(0.013, 0.058, -0.625);
    earR.rotation.z = -0.14;
    const frontPin = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0022, 0.0025, 0.02, 6),
      new THREE.MeshBasicMaterial({ color: 0xfde047 })
    );
    frontPin.position.set(0, 0.058, -0.625);
    gun.add(frontBase, earL, earR, frontPin);

    const slantBrake = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.015, 0.048, 12), darkMetal);
    slantBrake.rotation.x = Math.PI / 2;
    slantBrake.position.set(0, 0.014, -0.705);
    gun.add(slantBrake);

    // 9. Starburst Muzzle Flash
    const flash = new THREE.Group();
    const flashMat = new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.94 });
    const coreCone = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.24, 6), flashMat);
    coreCone.rotation.x = -Math.PI / 2;
    coreCone.position.z = -0.06;
    const crossA = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), new THREE.MeshBasicMaterial({ color: 0xffea99, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
    flash.add(coreCone, crossA);
    flash.position.set(0, 0.014, -0.745);
    flash.visible = false;
    gun.add(flash);

    gun.traverse((c) => {
      if (c.isMesh && c !== flash && c !== coreCone && c !== crossA) c.castShadow = true;
    });

    return { gun, flash };
  }

  function setLayerRecursive(obj, layer) {
    obj.layers.set(layer);
    obj.traverse((child) => child.layers.set(layer));
  }

  function createPlayerEntity(teamCfg, scene, textures) {
    const ownLayer = teamCfg.id === 1 ? 1 : 2;
    const enemyLayer = teamCfg.id === 1 ? 2 : 1;

    const camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.08, 230);
    camera.layers.enable(0);
    camera.layers.enable(ownLayer);
    camera.rotation.order = 'YXZ';

    // FPS AK-47 Viewmodel + Camo Sleeves & Gloved Hands
    const viewRoot = new THREE.Group();
    const { gun: fpsGun, flash: fpsFlash } = buildRifleMesh(teamCfg.colorHex, textures);
    fpsGun.position.set(0.21, -0.19, -0.42);
    viewRoot.add(fpsGun);

    const sleeveMat = new THREE.MeshStandardMaterial({
      map: teamCfg.id === 1 ? textures.ctSleeve : textures.tSleeve,
      roughness: 0.85
    });
    const gloveMat = new THREE.MeshStandardMaterial({
      color: teamCfg.id === 1 ? 0x1d4ed8 : 0x1f242c,
      roughness: 0.78
    });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xd6a884, roughness: 0.8 });

    const rForearm = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.064, 0.42, 10), sleeveMat);
    rForearm.rotation.x = Math.PI / 2 - 0.06;
    rForearm.rotation.z = -0.22;
    rForearm.position.set(0.068, -0.125, 0.28);
    fpsGun.add(rForearm);

    const rGlove = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.068, 0.085), gloveMat);
    rGlove.position.set(0.008, -0.095, 0.13);
    rGlove.rotation.x = 0.28;
    fpsGun.add(rGlove);

    const lForearm = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.064, 0.46, 10), sleeveMat);
    lForearm.rotation.x = Math.PI / 2 - 0.18;
    lForearm.rotation.z = 0.54;
    lForearm.position.set(-0.18, -0.145, -0.06);
    fpsGun.add(lForearm);

    const lGlove = new THREE.Mesh(new THREE.BoxGeometry(0.064, 0.058, 0.095), gloveMat);
    lGlove.position.set(-0.008, -0.042, -0.265);
    fpsGun.add(lGlove);

    const lThumb = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.032, 0.048), gloveMat);
    lThumb.position.set(-0.028, -0.008, -0.255);
    lThumb.rotation.z = -0.35;
    fpsGun.add(lThumb);

    setLayerRecursive(viewRoot, ownLayer);
    camera.add(viewRoot);
    scene.add(camera);

    // Dynamic Muzzle Flash PointLight
    const muzzleLight = new THREE.PointLight(0xffb74d, 0, 7.5, 2.0);
    scene.add(muzzleLight);

    // Full 3rd-Person Realistic Human Tactical Operator (visible to opponent)
    const bodyGroup = new THREE.Group();
    const suitMat = new THREE.MeshStandardMaterial({
      map: teamCfg.id === 1 ? textures.ctSleeve : textures.tSleeve,
      roughness: 0.78
    });
    const pantsMat = new THREE.MeshStandardMaterial({
      color: teamCfg.id === 1 ? 0x1e3a5f : 0x574332,
      roughness: 0.85
    });
    const vestMat = new THREE.MeshStandardMaterial({ color: 0x1e242d, roughness: 0.68, metalness: 0.22 });
    const pouchMat = new THREE.MeshStandardMaterial({ color: 0x2b3340, roughness: 0.75, metalness: 0.12 });
    const bootMat = new THREE.MeshStandardMaterial({ color: 0x15181e, roughness: 0.86, metalness: 0.1 });
    const accentBadgeMat = new THREE.MeshStandardMaterial({ color: teamCfg.colorHex, roughness: 0.45 });
    const visorMat = new THREE.MeshStandardMaterial({
      color: teamCfg.id === 1 ? 0x38bdf8 : 0xf59e0b,
      emissive: teamCfg.id === 1 ? 0x0284c7 : 0x7c2d12,
      emissiveIntensity: 0.38,
      roughness: 0.15,
      metalness: 0.75
    });

    // Helper for sculpted human combat boot
    const buildBoot = () => {
      const boot = new THREE.Group();
      const ankle = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.068, 0.12, 10), bootMat);
      ankle.position.set(0, 0.06, 0);
      const sole = new THREE.Mesh(new THREE.BoxGeometry(0.125, 0.045, 0.25), bootMat);
      sole.position.set(0, 0.022, -0.045);
      const toe = new THREE.Mesh(new THREE.SphereGeometry(0.064, 10, 8), bootMat);
      toe.scale.set(0.96, 0.65, 1.35);
      toe.position.set(0, 0.055, -0.105);
      boot.add(ankle, sole, toe);
      boot.traverse((c) => { c.castShadow = true; });
      return boot;
    };

    // Multi-Joint Articulated Human Legs (Hip -> Thigh -> Knee -> Shin -> Boot)
    const buildLeg = (sideSign) => {
      const hipPivot = new THREE.Group();
      hipPivot.position.set(sideSign * 0.115, 0.88, 0);

      const hipSphere = new THREE.Mesh(new THREE.SphereGeometry(0.095, 10, 8), pantsMat);
      const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.096, 0.076, 0.42, 12), pantsMat);
      thigh.position.y = -0.21;
      thigh.castShadow = true;

      // Drop-leg holster on right thigh
      if (sideSign > 0) {
        const holster = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.16, 0.1), pouchMat);
        holster.position.set(0.085, -0.22, 0.01);
        hipPivot.add(holster);
      }

      const kneePivot = new THREE.Group();
      kneePivot.position.set(0, -0.42, 0);

      const kneeJoint = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), pantsMat);
      const kneePad = new THREE.Mesh(new THREE.SphereGeometry(0.068, 10, 8), vestMat);
      kneePad.scale.set(1.0, 1.15, 0.65);
      kneePad.position.set(0, 0, -0.045);

      const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.056, 0.36, 12), pantsMat);
      shin.position.y = -0.18;
      shin.castShadow = true;

      const boot = buildBoot();
      boot.position.set(0, -0.46, 0);

      kneePivot.add(kneeJoint, kneePad, shin, boot);
      hipPivot.add(hipSphere, thigh, kneePivot);
      return { hipPivot, kneePivot };
    };

    const leftLeg = buildLeg(-1);
    const rightLeg = buildLeg(1);

    // Sculpted Pelvis & Utility Gun-Belt
    const torsoGroup = new THREE.Group();
    torsoGroup.position.set(0, 0.88, 0);

    const pelvis = new THREE.Mesh(new THREE.CylinderGeometry(0.165, 0.155, 0.14, 12), pantsMat);
    pelvis.scale.set(1.15, 1, 0.72);
    pelvis.position.y = 0.04;
    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.175, 0.065, 14), vestMat);
    belt.scale.set(1.15, 1, 0.76);
    belt.position.y = 0.09;
    torsoGroup.add(pelvis, belt);

    // Muscular Human Ribcage / Chest
    const chest = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.165, 0.48, 14), suitMat);
    chest.scale.set(1.18, 1, 0.68);
    chest.position.y = 0.34;
    chest.castShadow = true;
    torsoGroup.add(chest);

    // Rounded Deltoid Shoulders
    [-1, 1].forEach((s) => {
      const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.092, 12, 10), suitMat);
      shoulder.position.set(s * 0.24, 0.51, 0);
      shoulder.castShadow = true;
      torsoGroup.add(shoulder);
    });

    // Sculpted Ballistic Plate Carrier + Pouches + Back Pack
    const frontPlate = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.36, 0.06), vestMat);
    frontPlate.position.set(0, 0.36, -0.14);
    frontPlate.castShadow = true;
    const backPack = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.34, 0.11), pouchMat);
    backPack.position.set(0, 0.37, 0.16);
    backPack.castShadow = true;
    const teamPatch = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.05, 0.015), accentBadgeMat);
    teamPatch.position.set(0.08, 0.46, -0.172);
    torsoGroup.add(frontPlate, backPack, teamPatch);

    for (let i = -1; i <= 1; i++) {
      const magPouch = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.12, 0.05), pouchMat);
      magPouch.position.set(i * 0.095, 0.25, -0.18);
      torsoGroup.add(magPouch);
    }

    // Anatomical Neck
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.072, 0.13, 12), skinMat);
    neck.position.set(0, 0.63, 0);
    torsoGroup.add(neck);

    // Realistic Human Head & Tactical Headgear
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.65, 0);

    const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.125, 16, 14), skinMat);
    cranium.scale.set(0.92, 1.12, 1.0);
    cranium.castShadow = true;
    const jaw = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.068, 0.1, 12), skinMat);
    jaw.position.set(0, -0.075, -0.025);
    const nose = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.05, 0.04), skinMat);
    nose.position.set(0, -0.015, -0.122);
    headGroup.add(cranium, jaw, nose);

    if (teamCfg.id === 1) {
      // CT: FAST Tactical Helmet + NVG Mount + Blue Goggles + Lower Balaclava Mask
      const mask = new THREE.Mesh(new THREE.SphereGeometry(0.122, 14, 10, 0, Math.PI * 2, Math.PI * 0.52, Math.PI * 0.48), vestMat);
      mask.scale.set(0.95, 1.06, 1.02);
      const helmetShell = new THREE.Mesh(
        new THREE.SphereGeometry(0.144, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.56),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.52, metalness: 0.25 })
      );
      helmetShell.position.y = 0.02;
      helmetShell.castShadow = true;
      const nvgMount = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.05, 0.03), pouchMat);
      nvgMount.position.set(0, 0.085, -0.135);
      const goggles = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.055, 16, 1, false, -0.9, 1.8), visorMat);
      goggles.rotation.y = Math.PI;
      goggles.position.set(0, 0.018, -0.01);
      headGroup.add(mask, helmetShell, nvgMount, goggles);
    } else {
      // T: Tactical Hood/Balaclava + Desert Scarf Wrap + Amber Ballistic Glasses
      const hoodMat = new THREE.MeshStandardMaterial({ color: 0x26211d, roughness: 0.88 });
      const scarfMat = new THREE.MeshStandardMaterial({ color: 0xc26d2d, roughness: 0.9 });
      const balaclava = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 14), hoodMat);
      balaclava.scale.set(0.95, 1.13, 1.02);
      balaclava.castShadow = true;
      const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.105, 0.042, 8, 16), scarfMat);
      scarf.rotation.x = Math.PI / 2;
      scarf.position.set(0, -0.11, 0);
      const shades = new THREE.Mesh(new THREE.CylinderGeometry(0.128, 0.128, 0.045, 16, 1, false, -0.85, 1.7), visorMat);
      shades.rotation.y = Math.PI;
      shades.position.set(0, 0.015, -0.01);
      headGroup.add(balaclava, scarf, shades);
    }

    // Multi-Joint Articulated Arms + Hands gripping 3rd-person Rifle
    const armRig = new THREE.Group();
    armRig.position.set(0, 1.38, 0);

    const buildArm = (xShoulder, elbowPos, handPos) => {
      const armGrp = new THREE.Group();
      const sVec = new THREE.Vector3(xShoulder, 0, 0);
      const eVec = new THREE.Vector3(...elbowPos);
      const hVec = new THREE.Vector3(...handPos);

      const makeLimb = (a, b, r1, r2, mat) => {
        const len = a.distanceTo(b);
        const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, len, 10), mat);
        mesh.position.copy(a).add(b).multiplyScalar(0.5);
        mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
        mesh.castShadow = true;
        return mesh;
      };

      const upper = makeLimb(sVec, eVec, 0.066, 0.054, suitMat);
      const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.056, 8, 8), suitMat);
      elbow.position.copy(eVec);
      const fore = makeLimb(eVec, hVec, 0.054, 0.044, suitMat);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.046, 8, 8), gloveMat);
      hand.position.copy(hVec);
      armGrp.add(upper, elbow, fore, hand);
      return armGrp;
    };

    // Left arm reaches across to support the AK-47 wooden handguard; right arm grips pistol grip
    const leftArmMesh = buildArm(-0.24, [-0.26, -0.18, -0.18], [0.09, -0.14, -0.54]);
    const rightArmMesh = buildArm(0.24, [0.27, -0.18, -0.08], [0.16, -0.16, -0.20]);

    const { gun: tpGun, flash: tpFlash } = buildRifleMesh(teamCfg.colorHex, textures);
    tpGun.position.set(0.14, -0.11, -0.34);
    tpGun.rotation.y = 0.16;
    tpGun.scale.setScalar(1.08);
    armRig.add(leftArmMesh, rightArmMesh, tpGun);

    bodyGroup.add(leftLeg.hipPivot, rightLeg.hipPivot, torsoGroup, headGroup, armRig);
    setLayerRecursive(bodyGroup, enemyLayer);
    scene.add(bodyGroup);

    return {
      id: teamCfg.id,
      team: teamCfg,
      camera,
      viewRoot,
      fpsGun,
      fpsFlash,
      muzzleLight,
      bodyGroup,
      torsoGroup,
      leftLegPivot: leftLeg.hipPivot,
      leftKneePivot: leftLeg.kneePivot,
      rightLegPivot: rightLeg.hipPivot,
      rightKneePivot: rightLeg.kneePivot,
      headGroup,
      armRig,
      tpFlash,
      pos: teamCfg.spawn.clone(),
      vel: new THREE.Vector3(),
      yaw: teamCfg.spawnYaw,
      pitch: 0,
      isGrounded: true,
      coyoteTimer: 0,
      jumpBufferTimer: 0,
      walkCycle: 0,
      lastStepIndex: 0,
      landDip: 0,
      hp: 100,
      armor: 100,
      isDead: false,
      deathCollapse: 0,
      magAmmo: MAG_SIZE,
      reserveAmmo: RESERVE_MAX,
      isReloading: false,
      reloadTimer: 0,
      fireCooldown: 0,
      muzzleTimer: 0,
      recoilOffset: 0,
      recoilPitch: 0,
      recoilYaw: 0,
      sprayHeat: 0,
      flinchPitch: 0,
      adsAmount: 0,
      damageFlashTimer: 0,
      hitmarkerTimer: 0,
      hitmarkerHeadshot: false,
      wsInput: { moveX: 0, moveY: 0, aimX: 0, aimY: 0, shoot: false, jump: false, reload: false, aim: false },
      touchInput: { moveX: 0, moveY: 0, aimX: 0, aimY: 0, shoot: false, jump: false, reload: false, aim: false }
    };
  }

  // ============================================================================
  // 6. MAIN GAME ENGINE
  // ============================================================================
  class DustDuelGame {
    constructor() {
      this.canvas = document.getElementById('game-canvas');
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        powerPreference: 'high-performance'
      });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 0.95;
      this.renderer.setScissorTest(true);

      this.scene = new THREE.Scene();
      this.scene.fog = new THREE.FogExp2(0xdcc098, 0.0085);

      this.sound = new SoundEngine();
      this.textures = createTextures();
      this._setupLights();
      this.arena = new DustArena(this.scene, this.textures);

      this.players = {
        1: createPlayerEntity(TEAMS[1], this.scene, this.textures),
        2: createPlayerEntity(TEAMS[2], this.scene, this.textures)
      };

      this.tracers = [];
      this.sparks = [];
      this.casings = [];
      this.decals = [];
      this.keys = new Set();
      this.mouseInput = { aimX: 0, aimY: 0, shoot: false, aim: false, locked: false };
      this.clock = new THREE.Clock();

      this.state = {
        phase: 'lobby',
        scores: { 1: 0, 2: 0 },
        roundNumber: 1,
        roundBannerTimer: 0,
        roomCode: '----',
        lanUrl: '',
        slots: { p1: false, p2: false },
        touchControlsEnabled: false,
        muted: false
      };

      this._bindUI();
      this._bindKeyboard();
      this._bindMouseAim();
      this._bindTouchPads();
      this._connectWebSocket();
      this._resetPositions();
      this._syncOverlays();
      this._resize();
      window.addEventListener('resize', () => this._resize());

      this.clock.start();
      requestAnimationFrame(() => this._loop());
    }

    _setupLights() {
      this.scene.add(new THREE.HemisphereLight(0xc9dff0, 0x8c6239, 0.46));
      this.scene.add(new THREE.AmbientLight(0xffe8c8, 0.22));

      const sun = new THREE.DirectionalLight(0xfff0cc, 1.15);
      sun.position.set(22, 34, 16);
      sun.castShadow = true;
      sun.shadow.mapSize.width = 1024;
      sun.shadow.mapSize.height = 1024;
      sun.shadow.camera.near = 5;
      sun.shadow.camera.far = 95;
      const d = 32;
      sun.shadow.camera.left = -d;
      sun.shadow.camera.right = d;
      sun.shadow.camera.top = d;
      sun.shadow.camera.bottom = -d;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.02;
      this.scene.add(sun);
    }

    _resize() {
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.renderer.setSize(w, h, false);
      const halfAspect = Math.max(0.4, (w / 2) / Math.max(1, h));
      [1, 2].forEach((id) => {
        this.players[id].camera.aspect = halfAspect;
        this.players[id].camera.updateProjectionMatrix();
      });
    }

    _bindUI() {
      this.ui = {
        lobbyOverlay: document.getElementById('lobby-overlay'),
        controlsModal: document.getElementById('controls-modal'),
        pauseOverlay: document.getElementById('pause-overlay'),
        roundBanner: document.getElementById('round-banner'),
        roundBannerTitle: document.getElementById('round-banner-title'),
        roundBannerSub: document.getElementById('round-banner-sub'),
        matchOverlay: document.getElementById('match-overlay'),
        matchWinnerTitle: document.getElementById('match-winner-title'),
        matchFinalScore: document.getElementById('match-final-score'),
        hudRoot: document.getElementById('hud-root'),
        scoreP1: document.getElementById('score-p1'),
        scoreP2: document.getElementById('score-p2'),
        pipsP1: document.querySelectorAll('#p1-pips .pip'),
        pipsP2: document.querySelectorAll('#p2-pips .pip'),
        roundLabel: document.getElementById('round-label'),
        roomCodeDisplay: document.getElementById('room-code-display'),
        lanUrlDisplay: document.getElementById('lan-url-display'),
        qrBox: document.getElementById('qr-box'),
        p1SlotBadge: document.getElementById('lobby-p1-status'),
        p2SlotBadge: document.getElementById('lobby-p2-status'),
        btnStartMatch: document.getElementById('btn-start-match'),
        btnPlayAgain: document.getElementById('btn-play-again'),
        btnResume: document.getElementById('btn-resume'),
        btnMute: document.getElementById('btn-mute'),
        btnTouchToggle: document.getElementById('btn-touch-toggle'),
        btnPause: document.getElementById('btn-pause'),
        touchOverlay: document.getElementById('touch-controls-overlay'),
        p1: {
          hpBar: document.getElementById('p1-hp-bar'),
          hpTrail: document.getElementById('p1-hp-trail'),
          hpText: document.getElementById('p1-hp-text'),
          armorBar: document.getElementById('p1-armor-bar'),
          armorText: document.getElementById('p1-armor-text'),
          ammoMag: document.getElementById('p1-ammo-mag'),
          ammoRes: document.getElementById('p1-ammo-res'),
          reloadBarWrap: document.getElementById('p1-reload-wrap'),
          reloadBar: document.getElementById('p1-reload-bar'),
          flash: document.getElementById('p1-damage-flash'),
          hitmarker: document.getElementById('p1-hitmarker'),
          crosshair: document.getElementById('p1-crosshair'),
          dmgFeed: document.getElementById('p1-damage-feed'),
          phoneTag: document.getElementById('p1-phone-tag'),
          mouseHint: document.getElementById('p1-mouse-hint')
        },
        p2: {
          hpBar: document.getElementById('p2-hp-bar'),
          hpTrail: document.getElementById('p2-hp-trail'),
          hpText: document.getElementById('p2-hp-text'),
          armorBar: document.getElementById('p2-armor-bar'),
          armorText: document.getElementById('p2-armor-text'),
          ammoMag: document.getElementById('p2-ammo-mag'),
          ammoRes: document.getElementById('p2-ammo-res'),
          reloadBarWrap: document.getElementById('p2-reload-wrap'),
          reloadBar: document.getElementById('p2-reload-bar'),
          flash: document.getElementById('p2-damage-flash'),
          hitmarker: document.getElementById('p2-hitmarker'),
          crosshair: document.getElementById('p2-crosshair'),
          dmgFeed: document.getElementById('p2-damage-feed'),
          phoneTag: document.getElementById('p2-phone-tag')
        }
      };

      const startMatch = () => {
        this.sound.unlock();
        this.startNewMatch();
      };

      document.getElementById('btn-start-match').addEventListener('click', startMatch);
      document.getElementById('btn-play-again').addEventListener('click', startMatch);
      document.getElementById('btn-back-lobby').addEventListener('click', () => this.returnToLobby());

      document.getElementById('btn-open-controls').addEventListener('click', () => {
        this.ui.controlsModal.classList.remove('hidden');
      });
      document.getElementById('btn-pause-controls').addEventListener('click', () => {
        this.ui.controlsModal.classList.remove('hidden');
      });
      document.getElementById('btn-close-controls').addEventListener('click', () => {
        this.ui.controlsModal.classList.add('hidden');
      });

      this.ui.btnPause.addEventListener('click', () => this.togglePause());
      document.getElementById('btn-resume').addEventListener('click', () => this.togglePause(false));
      document.getElementById('btn-restart-match').addEventListener('click', () => {
        this.sound.unlock();
        this.startNewMatch();
      });
      document.getElementById('btn-pause-lobby').addEventListener('click', () => this.returnToLobby());

      this.ui.btnMute.addEventListener('click', () => {
        this.sound.unlock();
        this.state.muted = !this.state.muted;
        this.sound.setMuted(this.state.muted);
        this.ui.btnMute.classList.toggle('is-muted', this.state.muted);
      });

      this.ui.btnTouchToggle.addEventListener('click', () => {
        this.state.touchControlsEnabled = !this.state.touchControlsEnabled;
        this.ui.btnTouchToggle.classList.toggle('is-active', this.state.touchControlsEnabled);
        this._syncOverlays();
      });

      window.DustDuelBridge = {
        handleBack: () => {
          if (!this.ui.controlsModal.classList.contains('hidden')) {
            this.ui.controlsModal.classList.add('hidden');
            return true;
          }
          if (this.state.phase === 'playing') {
            this.togglePause(true);
            return true;
          }
          if (this.state.phase === 'paused') {
            this.togglePause(false);
            return true;
          }
          return false;
        },
        onHostPause: () => {
          if (this.sound.ctx && this.sound.ctx.state === 'running') {
            this.sound.ctx.suspend().catch(() => {});
          }
        },
        onHostResume: () => {
          if (this.sound.ctx && this.sound.ctx.state === 'suspended') {
            this.sound.ctx.resume().catch(() => {});
          }
        }
      };
    }

    _broadcastGameState() {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'game_state', phase: this.state.phase }));
      }
    }

    _syncOverlays() {
      const p = this.state.phase;
      this.ui.lobbyOverlay.classList.toggle('hidden', p !== 'lobby');
      this.ui.pauseOverlay.classList.toggle('hidden', p !== 'paused');
      this.ui.roundBanner.classList.toggle('hidden', p !== 'roundOver');
      this.ui.matchOverlay.classList.toggle('hidden', p !== 'matchOver');
      this.ui.hudRoot.classList.toggle('hidden', p === 'lobby');
      this.ui.touchOverlay.classList.toggle(
        'hidden',
        !(this.state.touchControlsEnabled && p === 'playing')
      );
      [1, 2].forEach((id) => {
        this.players[id].viewRoot.visible = p !== 'lobby';
      });
      if (p !== 'playing') {
        this.mouseInput.shoot = false;
        this.mouseInput.aim = false;
        if (document.pointerLockElement === this.canvas && document.exitPointerLock) {
          try { document.exitPointerLock(); } catch (_) {}
        }
      }
      this._syncMouseHint();
      if (p === 'lobby' && this.ui.btnStartMatch) {
        setTimeout(() => this.ui.btnStartMatch.focus({ preventScroll: true }), 40);
      } else if (p === 'paused' && this.ui.btnResume) {
        setTimeout(() => this.ui.btnResume.focus({ preventScroll: true }), 40);
      } else if (p === 'matchOver' && this.ui.btnPlayAgain) {
        setTimeout(() => this.ui.btnPlayAgain.focus({ preventScroll: true }), 40);
      }
      this._broadcastGameState();
    }

    _syncMouseHint() {
      const hint = this.ui?.p1?.mouseHint;
      if (!hint) return;
      const show = this.state.phase === 'playing' && !this.mouseInput.locked && !this.state.touchControlsEnabled;
      hint.classList.toggle('hidden', !show);
    }

    startNewMatch() {
      this.state.scores = { 1: 0, 2: 0 };
      this.state.roundNumber = 1;
      this.state.phase = 'playing';
      this._resetPositions();
      this._syncScoreboard();
      this._syncOverlays();
    }

    returnToLobby() {
      this.state.phase = 'lobby';
      this._resetPositions();
      this._syncOverlays();
    }

    togglePause(forceState) {
      if (this.state.phase !== 'playing' && this.state.phase !== 'paused') return;
      const shouldPause = typeof forceState === 'boolean' ? forceState : this.state.phase === 'playing';
      this.state.phase = shouldPause ? 'paused' : 'playing';
      this._syncOverlays();
    }

    _resetPositions() {
      [1, 2].forEach((id) => {
        const p = this.players[id];
        p.pos.copy(p.team.spawn);
        p.vel.set(0, 0, 0);
        p.yaw = p.team.spawnYaw;
        p.pitch = 0;
        p.camera.position.set(p.pos.x, p.pos.y + PLAYER_EYE_HEIGHT, p.pos.z);
        p.camera.rotation.set(0, p.yaw, 0);
        p.camera.fov = BASE_FOV;
        p.camera.updateProjectionMatrix();
        p.isGrounded = true;
        p.coyoteTimer = 0;
        p.jumpBufferTimer = 0;
        p.walkCycle = 0;
        p.lastStepIndex = 0;
        p.landDip = 0;
        p.hp = 100;
        p.armor = 100;
        p.isDead = false;
        p.deathCollapse = 0;
        p.bodyGroup.position.copy(p.pos);
        p.bodyGroup.rotation.set(0, p.yaw, 0);
        p.torsoGroup.rotation.set(0, 0, 0);
        p.leftLegPivot.rotation.set(0, 0, 0);
        p.rightLegPivot.rotation.set(0, 0, 0);
        p.leftKneePivot.rotation.set(0, 0, 0);
        p.rightKneePivot.rotation.set(0, 0, 0);
        p.armRig.rotation.set(0, 0, 0);
        p.headGroup.rotation.set(0, 0, 0);
        p.magAmmo = MAG_SIZE;
        p.reserveAmmo = RESERVE_MAX;
        p.isReloading = false;
        p.reloadTimer = 0;
        p.fireCooldown = 0;
        p.muzzleTimer = 0;
        p.muzzleLight.intensity = 0;
        p.fpsFlash.visible = false;
        p.tpFlash.visible = false;
        p.recoilOffset = 0;
        p.recoilPitch = 0;
        p.recoilYaw = 0;
        p.sprayHeat = 0;
        p.flinchPitch = 0;
        p.adsAmount = 0;
        p.damageFlashTimer = 0;
        p.hitmarkerTimer = 0;
      });
      this._syncHUD(1);
      this._syncHUD(2);
    }

    _bindKeyboard() {
      window.addEventListener('keydown', (e) => {
        this.keys.add(e.code);
        if (e.code === 'Escape' && !this.mouseInput.locked && window.DustDuelBridge) {
          window.DustDuelBridge.handleBack();
        }
        if (
          ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code) &&
          this.state.phase === 'playing'
        ) {
          e.preventDefault();
        }
      });
      window.addEventListener('keyup', (e) => this.keys.delete(e.code));
      window.addEventListener('blur', () => {
        this.keys.clear();
        this.mouseInput.shoot = false;
        this.mouseInput.aim = false;
      });
    }

    _bindMouseAim() {
      const isFinePointer = () =>
        typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches;

      this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

      this.canvas.addEventListener('click', () => {
        if (this.state.phase !== 'playing' || this.state.touchControlsEnabled) return;
        this.sound.unlock();
        if (isFinePointer() && document.pointerLockElement !== this.canvas && this.canvas.requestPointerLock) {
          try {
            const res = this.canvas.requestPointerLock();
            if (res && typeof res.catch === 'function') res.catch(() => {});
          } catch (_) {}
        }
      });

      document.addEventListener('pointerlockchange', () => {
        this.mouseInput.locked = document.pointerLockElement === this.canvas;
        if (!this.mouseInput.locked) {
          this.mouseInput.shoot = false;
          this.mouseInput.aim = false;
        }
        this._syncMouseHint();
      });

      document.addEventListener('mousemove', (e) => {
        if (!this.mouseInput.locked || this.state.phase !== 'playing') return;
        this.mouseInput.aimX += (e.movementX || 0) * 0.0022;
        this.mouseInput.aimY += (e.movementY || 0) * 0.0020;
      });

      window.addEventListener('mousedown', (e) => {
        if (this.state.phase !== 'playing') return;
        if (!this.mouseInput.locked && e.target !== this.canvas) return;
        if (this.state.touchControlsEnabled) return;
        this.sound.unlock();
        if (e.button === 0) this.mouseInput.shoot = true;
        if (e.button === 2) this.mouseInput.aim = true;
      });

      window.addEventListener('mouseup', (e) => {
        if (e.button === 0) this.mouseInput.shoot = false;
        if (e.button === 2) this.mouseInput.aim = false;
      });
    }

    _bindTouchPads() {
      [1, 2].forEach((pid) => {
        const stick = document.getElementById(`touch-stick-p${pid}`);
        const knob = document.getElementById(`touch-knob-p${pid}`);
        const aimPad = document.getElementById(`touch-aim-p${pid}`);
        const fireBtn = document.getElementById(`touch-fire-p${pid}`);
        const jumpBtn = document.getElementById(`touch-jump-p${pid}`);
        const reloadBtn = document.getElementById(`touch-reload-p${pid}`);
        if (!stick || !knob) return;

        let stickTouchId = null;
        let stickCenter = { x: 0, y: 0 };
        const maxR = 34;

        stick.addEventListener('pointerdown', (e) => {
          this.sound.unlock();
          stickTouchId = e.pointerId;
          stick.setPointerCapture(e.pointerId);
          const rect = stick.getBoundingClientRect();
          stickCenter = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        });
        stick.addEventListener('pointermove', (e) => {
          if (e.pointerId !== stickTouchId) return;
          const dx = e.clientX - stickCenter.x;
          const dy = e.clientY - stickCenter.y;
          const dist = Math.hypot(dx, dy);
          const clamped = Math.min(dist, maxR);
          const angle = Math.atan2(dy, dx);
          const nx = dist > 0.001 ? (Math.cos(angle) * clamped) / maxR : 0;
          const ny = dist > 0.001 ? (Math.sin(angle) * clamped) / maxR : 0;
          knob.style.transform = `translate(${nx * maxR}px, ${ny * maxR}px)`;
          this.players[pid].touchInput.moveX = nx;
          this.players[pid].touchInput.moveY = -ny;
        });
        const resetStick = (e) => {
          if (e.pointerId !== stickTouchId) return;
          stickTouchId = null;
          knob.style.transform = 'translate(0px, 0px)';
          this.players[pid].touchInput.moveX = 0;
          this.players[pid].touchInput.moveY = 0;
        };
        stick.addEventListener('pointerup', resetStick);
        stick.addEventListener('pointercancel', resetStick);

        let aimTouchId = null;
        let lastAimX = 0;
        let lastAimY = 0;
        if (aimPad) {
          aimPad.addEventListener('pointerdown', (e) => {
            this.sound.unlock();
            aimTouchId = e.pointerId;
            aimPad.setPointerCapture(e.pointerId);
            lastAimX = e.clientX;
            lastAimY = e.clientY;
          });
          aimPad.addEventListener('pointermove', (e) => {
            if (e.pointerId !== aimTouchId) return;
            const dx = e.clientX - lastAimX;
            const dy = e.clientY - lastAimY;
            lastAimX = e.clientX;
            lastAimY = e.clientY;
            this.players[pid].touchInput.aimX += dx * 0.006;
            this.players[pid].touchInput.aimY += dy * 0.0045;
          });
          const endAim = (e) => {
            if (e.pointerId === aimTouchId) aimTouchId = null;
          };
          aimPad.addEventListener('pointerup', endAim);
          aimPad.addEventListener('pointercancel', endAim);
        }

        const bindBtn = (el, key) => {
          if (!el) return;
          el.addEventListener('pointerdown', (e) => {
            this.sound.unlock();
            el.setPointerCapture(e.pointerId);
            this.players[pid].touchInput[key] = true;
          });
          const up = () => {
            this.players[pid].touchInput[key] = false;
          };
          el.addEventListener('pointerup', up);
          el.addEventListener('pointercancel', up);
        };
        bindBtn(fireBtn, 'shoot');
        bindBtn(jumpBtn, 'jump');
        bindBtn(reloadBtn, 'reload');
      });
    }

    _connectWebSocket() {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const host = window.location.host;
      if (!host) return;
      const wsUrl = `${protocol}//${host}/ws`;

      let heartbeatId = null;
      const connect = () => {
        try {
          const ws = new WebSocket(wsUrl);
          this.ws = ws;
          ws.addEventListener('open', () => {
            ws.send(JSON.stringify({ type: 'register_tv' }));
            this._broadcastGameState();
            if (heartbeatId) clearInterval(heartbeatId);
            heartbeatId = setInterval(() => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'ping' }));
              }
            }, 20000);
          });
          ws.addEventListener('message', (ev) => {
            try {
              const msg = JSON.parse(ev.data);
              if (msg.type === 'room_info') {
                this.state.roomCode = msg.roomCode || '----';
                this.state.lanUrl = msg.controllerUrl || '';
                this.ui.roomCodeDisplay.textContent = this.state.roomCode;
                const isLoopback = ['localhost', '127.0.0.1', '0.0.0.0'].includes(window.location.hostname);
                const fullUrl = !isLoopback
                  ? `${window.location.origin}/controller.html?room=${this.state.roomCode}`
                  : (this.state.lanUrl || `${window.location.origin}/controller.html?room=${this.state.roomCode}`);
                if (this.ui.lanUrlDisplay) {
                  this.ui.lanUrlDisplay.textContent = fullUrl;
                }
                if (this.ui.qrBox && typeof window.qrcode === 'function') {
                  const qr = window.qrcode(0, 'M');
                  qr.addData(fullUrl);
                  qr.make();
                  this.ui.qrBox.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
                }
              } else if (msg.type === 'slot_status') {
                this.state.slots = { p1: !!msg.p1, p2: !!msg.p2 };
                this._syncSlotBadges();
                this._broadcastGameState();
              } else if (msg.type === 'game_control') {
                this.sound.unlock();
                if (msg.action === 'start_match' || msg.action === 'restart_match') {
                  this.startNewMatch();
                } else if (msg.action === 'toggle_pause') {
                  this.togglePause();
                } else if (msg.action === 'return_lobby') {
                  this.returnToLobby();
                }
              } else if (msg.type === 'input' && (msg.player === 1 || msg.player === 2)) {
                const p = this.players[msg.player];
                p.wsInput.moveX = Number(msg.moveX) || 0;
                p.wsInput.moveY = Number(msg.moveY) || 0;
                p.wsInput.aimX += Number(msg.aimX) || 0;
                p.wsInput.aimY += Number(msg.aimY) || 0;
                p.wsInput.shoot = !!msg.shoot;
                p.wsInput.jump = !!msg.jump;
                p.wsInput.reload = !!msg.reload;
                p.wsInput.aim = !!msg.aim;
              }
            } catch (_) {}
          });
          ws.addEventListener('close', () => {
            if (heartbeatId) {
              clearInterval(heartbeatId);
              heartbeatId = null;
            }
            setTimeout(connect, 2000);
          });
        } catch (_) {}
      };
      connect();
    }

    _syncSlotBadges() {
      const { p1, p2 } = this.state.slots;
      this.ui.p1SlotBadge.textContent = p1 ? 'PHONE PAIRED' : 'WAITING FOR PHONE';
      this.ui.p1SlotBadge.classList.toggle('is-paired', p1);
      this.ui.p2SlotBadge.textContent = p2 ? 'PHONE PAIRED' : 'WAITING FOR PHONE';
      this.ui.p2SlotBadge.classList.toggle('is-paired', p2);
      this.ui.p1.phoneTag.classList.toggle('hidden', !p1);
      this.ui.p2.phoneTag.classList.toggle('hidden', !p2);
    }

    _gatherPlayerInput(id, dt) {
      const p = this.players[id];
      let moveX = 0;
      let moveY = 0;
      let turnYaw = 0;
      let turnPitch = 0;
      let shoot = false;
      let jump = false;
      let reload = false;
      let aim = false;

      if (id === 1) {
        if (this.keys.has('KeyA')) moveX -= 1;
        if (this.keys.has('KeyD')) moveX += 1;
        if (this.keys.has('KeyW')) moveY += 1;
        if (this.keys.has('KeyS')) moveY -= 1;
        if (this.keys.has('KeyQ') || this.keys.has('KeyF')) turnYaw += TURN_SPEED * dt;
        if (this.keys.has('KeyE') || this.keys.has('KeyG')) turnYaw -= TURN_SPEED * dt;
        if (this.keys.has('Space')) jump = true;
        if (this.keys.has('ShiftLeft') || this.mouseInput.shoot) shoot = true;
        if (this.keys.has('KeyR')) reload = true;
        if (this.keys.has('KeyV') || this.mouseInput.aim) aim = true;
        turnYaw -= this.mouseInput.aimX;
        turnPitch -= this.mouseInput.aimY;
        this.mouseInput.aimX = 0;
        this.mouseInput.aimY = 0;
      } else {
        if (this.keys.has('ArrowLeft')) moveX -= 1;
        if (this.keys.has('ArrowRight')) moveX += 1;
        if (this.keys.has('ArrowUp')) moveY += 1;
        if (this.keys.has('ArrowDown')) moveY -= 1;
        if (this.keys.has('KeyN')) turnYaw += TURN_SPEED * dt;
        if (this.keys.has('KeyM')) turnYaw -= TURN_SPEED * dt;
        if (this.keys.has('Slash') || this.keys.has('ControlRight')) jump = true;
        if (this.keys.has('ShiftRight') || this.keys.has('Enter')) shoot = true;
        if (this.keys.has('Backspace')) reload = true;
        if (this.keys.has('Period')) aim = true;
      }

      moveX += p.wsInput.moveX;
      moveY += p.wsInput.moveY;
      turnYaw -= p.wsInput.aimX;
      turnPitch -= p.wsInput.aimY;
      p.wsInput.aimX = 0;
      p.wsInput.aimY = 0;
      shoot = shoot || p.wsInput.shoot;
      jump = jump || p.wsInput.jump;
      reload = reload || p.wsInput.reload;
      aim = aim || p.wsInput.aim;

      moveX += p.touchInput.moveX;
      moveY += p.touchInput.moveY;
      turnYaw -= p.touchInput.aimX;
      turnPitch -= p.touchInput.aimY;
      p.touchInput.aimX = 0;
      p.touchInput.aimY = 0;
      shoot = shoot || p.touchInput.shoot;
      jump = jump || p.touchInput.jump;
      reload = reload || p.touchInput.reload;

      const len = Math.hypot(moveX, moveY);
      if (len > 1) {
        moveX /= len;
        moveY /= len;
      }

      return { moveX, moveY, turnYaw, turnPitch, shoot, jump, reload, aim };
    }

    _updatePlayer(id, dt) {
      const p = this.players[id];
      const other = this.players[id === 1 ? 2 : 1];
      const inp = this._gatherPlayerInput(id, dt);

      // ADS Aim zoom & speed scaling
      p.adsAmount = THREE.MathUtils.lerp(p.adsAmount, inp.aim ? 1 : 0, Math.min(1, dt * 13));
      const targetFov = THREE.MathUtils.lerp(BASE_FOV, ADS_FOV, p.adsAmount);
      if (Math.abs(p.camera.fov - targetFov) > 0.05) {
        p.camera.fov = targetFov;
        p.camera.updateProjectionMatrix();
      }
      const aimSens = THREE.MathUtils.lerp(1.0, 0.56, p.adsAmount);

      p.yaw += inp.turnYaw * aimSens;
      p.pitch = Math.max(-0.88, Math.min(0.88, p.pitch + inp.turnPitch * aimSens));

      // Momentum-based Ground Friction + Acceleration + Air Control
      const sinY = Math.sin(p.yaw);
      const cosY = Math.cos(p.yaw);
      const wishDirX = (-sinY) * inp.moveY + cosY * inp.moveX;
      const wishDirZ = (-cosY) * inp.moveY + (-sinY) * inp.moveX;
      const wishMag = Math.hypot(wishDirX, wishDirZ);
      const maxSpd = MAX_SPEED * THREE.MathUtils.lerp(1.0, 0.65, p.adsAmount);

      if (p.isGrounded) {
        // Apply crisp CS-style ground friction
        const horizSpeed = Math.hypot(p.vel.x, p.vel.z);
        if (horizSpeed > 0.001) {
          const drop = horizSpeed * GROUND_FRICTION * dt;
          const newSpeed = Math.max(0, horizSpeed - drop);
          const scale = newSpeed / horizSpeed;
          p.vel.x *= scale;
          p.vel.z *= scale;
        }
        if (wishMag > 0.001) {
          const addX = (wishDirX / wishMag) * GROUND_ACCEL * dt;
          const addZ = (wishDirZ / wishMag) * GROUND_ACCEL * dt;
          p.vel.x += addX;
          p.vel.z += addZ;
        }
      } else if (wishMag > 0.001) {
        p.vel.x += (wishDirX / wishMag) * AIR_ACCEL * dt;
        p.vel.z += (wishDirZ / wishMag) * AIR_ACCEL * dt;
      }

      const finalHoriz = Math.hypot(p.vel.x, p.vel.z);
      if (finalHoriz > maxSpd) {
        p.vel.x = (p.vel.x / finalHoriz) * maxSpd;
        p.vel.z = (p.vel.z / finalHoriz) * maxSpd;
      }

      // Apply XZ movement & smooth sliding collision
      p.pos.x += p.vel.x * dt;
      p.pos.z += p.vel.z * dt;
      this.arena.resolveHorizontalCollision(p.pos, p.pos.y);

      // Player-vs-Player separation
      const dxP = p.pos.x - other.pos.x;
      const dzP = p.pos.z - other.pos.z;
      const distP = Math.hypot(dxP, dzP);
      const minSep = PLAYER_RADIUS * 2;
      if (distP > 0.001 && distP < minSep && Math.abs(p.pos.y - other.pos.y) < PLAYER_HEIGHT) {
        const push = (minSep - distP) * 0.5;
        p.pos.x += (dxP / distP) * push;
        p.pos.z += (dzP / distP) * push;
        this.arena.resolveHorizontalCollision(p.pos, p.pos.y);
      }

      // Coyote Time + Jump Buffer
      if (p.isGrounded) p.coyoteTimer = 0.1;
      else p.coyoteTimer = Math.max(0, p.coyoteTimer - dt);

      if (inp.jump) p.jumpBufferTimer = 0.1;
      else p.jumpBufferTimer = Math.max(0, p.jumpBufferTimer - dt);

      if (p.jumpBufferTimer > 0 && p.coyoteTimer > 0) {
        p.vel.y = JUMP_VELOCITY;
        p.isGrounded = false;
        p.coyoteTimer = 0;
        p.jumpBufferTimer = 0;
      }

      const wasAirborne = !p.isGrounded;
      const fallSpeedBefore = p.vel.y;
      p.vel.y -= GRAVITY * dt;
      p.pos.y += p.vel.y * dt;

      // Ceiling collision
      const ceilY = this.arena.getCeilingHeightAt(p.pos.x, p.pos.z, p.pos.y);
      if (p.pos.y + PLAYER_HEIGHT > ceilY && p.vel.y > 0) {
        p.pos.y = ceilY - PLAYER_HEIGHT;
        p.vel.y = 0;
      }

      // Floor & Ramp resolution
      const floorY = this.arena.getFloorHeightAt(p.pos.x, p.pos.z, p.pos.y);
      if (p.pos.y <= floorY) {
        p.pos.y = floorY;
        p.vel.y = 0;
        p.isGrounded = true;
        if (wasAirborne && fallSpeedBefore < -5.5) {
          p.landDip = Math.min(0.16, Math.abs(fallSpeedBefore) * 0.014);
          this.sound.playFootstep(id === 1 ? -0.4 : 0.4, true);
        }
      } else if (p.pos.y > floorY + 0.08) {
        p.isGrounded = false;
      }

      p.landDip = THREE.MathUtils.lerp(p.landDip, 0, Math.min(1, dt * 14));

      // Timers & Recoil Recovery
      if (p.fireCooldown > 0) p.fireCooldown -= dt;
      if (p.muzzleTimer > 0) {
        p.muzzleTimer -= dt;
        const showFlash = p.muzzleTimer > 0;
        p.fpsFlash.visible = showFlash;
        p.tpFlash.visible = showFlash;
        p.muzzleLight.intensity = showFlash ? 3.4 : 0;
      }
      if (p.damageFlashTimer > 0) p.damageFlashTimer = Math.max(0, p.damageFlashTimer - dt);
      if (p.hitmarkerTimer > 0) p.hitmarkerTimer = Math.max(0, p.hitmarkerTimer - dt);

      p.recoilOffset = THREE.MathUtils.lerp(p.recoilOffset, 0, Math.min(1, dt * 16));
      p.recoilPitch = THREE.MathUtils.lerp(p.recoilPitch, 0, Math.min(1, dt * 12));
      p.recoilYaw = THREE.MathUtils.lerp(p.recoilYaw, 0, Math.min(1, dt * 12));
      p.flinchPitch = THREE.MathUtils.lerp(p.flinchPitch, 0, Math.min(1, dt * 15));
      p.sprayHeat = Math.max(0, p.sprayHeat - dt * 2.4);

      if (inp.reload && !p.isReloading && p.magAmmo < MAG_SIZE && p.reserveAmmo > 0) {
        p.isReloading = true;
        p.reloadTimer = RELOAD_DURATION;
        this.sound.playReload();
      }
      if (p.isReloading) {
        p.reloadTimer -= dt;
        if (p.reloadTimer <= 0) {
          const load = Math.min(MAG_SIZE - p.magAmmo, p.reserveAmmo);
          p.magAmmo += load;
          p.reserveAmmo -= load;
          p.isReloading = false;
          p.reloadTimer = 0;
        }
      }

      const speedRatio = Math.min(1, Math.hypot(p.vel.x, p.vel.z) / MAX_SPEED);
      if (inp.shoot && !p.isReloading && p.fireCooldown <= 0) {
        if (p.magAmmo > 0) {
          this._fireWeapon(p, other, speedRatio);
        } else {
          p.fireCooldown = 0.28;
          this.sound.playDryFire();
          if (p.reserveAmmo > 0) {
            p.isReloading = true;
            p.reloadTimer = RELOAD_DURATION;
            this.sound.playReload();
          }
        }
      }

      // Stride Cycle & Footsteps
      if (speedRatio > 0.14 && p.isGrounded) {
        p.walkCycle += dt * 10.5 * speedRatio;
        const stepIdx = Math.floor(p.walkCycle / Math.PI);
        if (stepIdx !== p.lastStepIndex) {
          p.lastStepIndex = stepIdx;
          this.sound.playFootstep(id === 1 ? -0.4 : 0.4, false);
        }
      } else {
        p.walkCycle = THREE.MathUtils.lerp(p.walkCycle, 0, Math.min(1, dt * 8));
      }

      // Sync Camera, Viewmodel & Muzzle Light
      const idleBreath = Math.sin(this.clock.elapsedTime * 2.1 + id) * 0.004;
      const bobScale = THREE.MathUtils.lerp(1.0, 0.25, p.adsAmount);
      const bobY = p.isGrounded ? Math.sin(p.walkCycle * 2) * 0.024 * speedRatio * bobScale : 0;
      const bobX = p.isGrounded ? Math.cos(p.walkCycle) * 0.015 * speedRatio * bobScale : 0;

      p.camera.position.set(p.pos.x, p.pos.y + PLAYER_EYE_HEIGHT + bobY - p.landDip + idleBreath, p.pos.z);
      p.camera.rotation.y = p.yaw + p.recoilYaw;
      p.camera.rotation.x = Math.max(-0.95, Math.min(0.95, p.pitch + p.recoilPitch + p.flinchPitch));

      const reloadTilt = p.isReloading ? Math.sin((p.reloadTimer / RELOAD_DURATION) * Math.PI) * 0.65 : 0;
      const gunX = THREE.MathUtils.lerp(0.21, 0.0, p.adsAmount);
      const gunY = THREE.MathUtils.lerp(-0.19, -0.064, p.adsAmount);
      const gunZ = THREE.MathUtils.lerp(-0.42, -0.29, p.adsAmount);
      p.fpsGun.position.set(gunX + bobX, gunY - reloadTilt * 0.16 - p.landDip * 0.3, gunZ + p.recoilOffset);
      p.fpsGun.rotation.x = p.recoilPitch * 1.3 - reloadTilt;
      p.fpsGun.rotation.z = reloadTilt * 0.45;

      const lightPos = new THREE.Vector3(0.15, -0.05, -0.9).applyEuler(p.camera.rotation);
      p.muzzleLight.position.copy(p.camera.position).add(lightPos);

      // Sync 3rd-person Human Soldier with Natural Knee Bend & Torso Stride
      p.bodyGroup.position.copy(p.pos);
      p.bodyGroup.rotation.y = p.yaw;
      const legSwing = p.isGrounded ? Math.sin(p.walkCycle) * 0.62 * speedRatio : 0.34;
      p.leftLegPivot.rotation.x = legSwing;
      p.rightLegPivot.rotation.x = -legSwing;
      p.leftKneePivot.rotation.x = p.isGrounded ? -Math.max(0, -legSwing) * 0.95 : -0.45;
      p.rightKneePivot.rotation.x = p.isGrounded ? -Math.max(0, legSwing) * 0.95 : -0.25;
      p.torsoGroup.rotation.x = -speedRatio * 0.06;
      p.armRig.rotation.x = p.pitch * 0.65;
      p.headGroup.rotation.x = p.pitch * 0.7;

      this._syncHUD(id, speedRatio);
    }

    _fireWeapon(shooter, target, speedRatio) {
      shooter.magAmmo -= 1;
      shooter.fireCooldown = FIRE_INTERVAL;
      shooter.muzzleTimer = 0.052;
      shooter.recoilOffset = 0.072;

      // Progressive CS-style spray heat
      shooter.sprayHeat = Math.min(1.0, shooter.sprayHeat + 0.14);
      const kickScale = THREE.MathUtils.lerp(1.0, 0.58, shooter.adsAmount);
      shooter.recoilPitch = Math.min(0.16, shooter.recoilPitch + 0.022 * kickScale);
      shooter.recoilYaw += (Math.random() - 0.5) * 0.016 * shooter.sprayHeat * kickScale;

      this.sound.playGunshot(shooter.id === 1 ? -0.45 : 0.45);
      this._spawnShellCasing(shooter);

      // Dynamic tactical spread (pinpoint when still + ADS, wider when running/airborne)
      const baseSpread = THREE.MathUtils.lerp(0.008, 0.0018, shooter.adsAmount);
      const moveSpread = speedRatio * 0.022 + (!shooter.isGrounded ? 0.032 : 0);
      const totalSpread = baseSpread + moveSpread + shooter.sprayHeat * 0.012;

      const origin = shooter.camera.position.clone();
      const dir = new THREE.Vector3(0, 0, -1).applyEuler(shooter.camera.rotation).normalize();
      dir.x += (Math.random() - 0.5) * totalSpread;
      dir.y += (Math.random() - 0.5) * totalSpread;
      dir.z += (Math.random() - 0.5) * totalSpread;
      dir.normalize();

      const ray = new THREE.Ray(origin, dir);
      const wallHit = this.arena.raycastWalls(ray);

      const headSphere = new THREE.Sphere(new THREE.Vector3(target.pos.x, target.pos.y + 1.64, target.pos.z), 0.24);
      const bodyBox = new THREE.Box3(
        new THREE.Vector3(target.pos.x - 0.34, target.pos.y + 0.05, target.pos.z - 0.34),
        new THREE.Vector3(target.pos.x + 0.34, target.pos.y + 1.48, target.pos.z + 0.34)
      );

      let enemyHitPoint = null;
      let enemyHitDist = Infinity;
      let isHeadshot = false;
      const tmpVec = new THREE.Vector3();

      if (ray.intersectSphere(headSphere, tmpVec)) {
        enemyHitDist = origin.distanceTo(tmpVec);
        enemyHitPoint = tmpVec.clone();
        isHeadshot = true;
      } else if (ray.intersectBox(bodyBox, tmpVec)) {
        enemyHitDist = origin.distanceTo(tmpVec);
        enemyHitPoint = tmpVec.clone();
      }

      let endPoint = origin.clone().addScaledVector(dir, 55);
      if (enemyHitPoint && enemyHitDist < wallHit.dist) {
        endPoint = enemyHitPoint;
        this._applyHit(shooter, target, isHeadshot, dir);
        this._spawnImpactBurst(endPoint, target.team.colorHex, 5);
      } else if (wallHit.point) {
        endPoint = wallHit.point;
        this._spawnImpactBurst(endPoint, 0xffe0a3, 4);
        if (wallHit.normal) {
          this._spawnImpactDecal(endPoint, wallHit.normal);
        }
      }

      const muzzleOffset = new THREE.Vector3(
        THREE.MathUtils.lerp(0.18, 0.0, shooter.adsAmount),
        -0.12,
        -0.58
      ).applyEuler(shooter.camera.rotation);
      this._spawnTracer(origin.clone().add(muzzleOffset), endPoint, shooter.team.colorHex);
    }

    _applyHit(shooter, victim, isHeadshot, shotDir) {
      let armorDmg = 0;
      let hpDmg = isHeadshot ? 55 : 24;

      if (victim.armor > 0) {
        if (isHeadshot) {
          armorDmg = Math.min(victim.armor, 25);
          hpDmg = 38;
        } else {
          armorDmg = Math.min(victim.armor, 15);
          hpDmg = 12;
        }
        victim.armor = Math.max(0, victim.armor - armorDmg);
      }

      victim.hp = Math.max(0, victim.hp - hpDmg);
      victim.damageFlashTimer = 0.28;
      victim.flinchPitch = 0.045;
      victim.vel.x += shotDir.x * 1.4;
      victim.vel.z += shotDir.z * 1.4;

      shooter.hitmarkerTimer = 0.22;
      shooter.hitmarkerHeadshot = isHeadshot;
      this.sound.playHit(isHeadshot);

      // Immediately refresh both HUDs so HP & Armor numbers/bars react on the exact hit frame (including lethal shots)
      this._syncHUD(victim.id, 0);
      this._syncHUD(shooter.id, 0);

      this._spawnFloatingDamage(shooter.id, hpDmg, isHeadshot);
      if (victim.hp <= 0) {
        victim.isDead = true;
        this._handleRoundElimination(shooter.id);
      }
    }

    _spawnFloatingDamage(shooterId, dmg, isHeadshot) {
      const feed = this.ui[shooterId === 1 ? 'p1' : 'p2'].dmgFeed;
      if (!feed) return;
      const el = document.createElement('div');
      el.className = `dmg-float ${isHeadshot ? 'is-crit' : ''}`;
      el.textContent = isHeadshot ? `-${dmg} HEADSHOT` : `-${dmg}`;
      feed.appendChild(el);
      setTimeout(() => el.remove(), 680);
    }

    _handleRoundElimination(winnerId) {
      if (this.state.phase !== 'playing') return;
      this.state.scores[winnerId] += 1;
      this._syncScoreboard();

      const wonMatch = this.state.scores[winnerId] >= ROUNDS_TO_WIN;
      this.sound.playRoundWin(wonMatch);

      if (wonMatch) {
        this.state.phase = 'matchOver';
        const team = TEAMS[winnerId];
        this.ui.matchWinnerTitle.textContent = `${team.name} WINS THE MATCH`;
        this.ui.matchWinnerTitle.style.color = team.cssColor;
        this.ui.matchFinalScore.textContent = `FINAL SCORE  ${this.state.scores[1]} — ${this.state.scores[2]}`;
      } else {
        this.state.phase = 'roundOver';
        this.state.roundBannerTimer = 3.0;
        const team = TEAMS[winnerId];
        this.ui.roundBannerTitle.textContent = `${team.name} WINS ROUND ${this.state.roundNumber}`;
        this.ui.roundBannerTitle.style.color = team.cssColor;
        this.ui.roundBannerSub.textContent = 'RESPAWNING IN 3s...';
      }
      this._syncOverlays();
    }

    _spawnTracer(start, end, colorHex) {
      const geo = new THREE.BufferGeometry().setFromPoints([start, end]);
      const mat = new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.92 });
      const line = new THREE.Line(geo, mat);
      this.scene.add(line);
      this.tracers.push({ line, life: 0.09, maxLife: 0.09 });
    }

    _spawnImpactBurst(point, colorHex, count = 4) {
      for (let i = 0; i < count; i++) {
        const geo = new THREE.SphereGeometry(0.055, 5, 5);
        const mat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.92 });
        const spark = new THREE.Mesh(geo, mat);
        spark.position.copy(point);
        this.scene.add(spark);
        const vel = new THREE.Vector3(
          (Math.random() - 0.5) * 4.5,
          Math.random() * 3.5 + 0.5,
          (Math.random() - 0.5) * 4.5
        );
        this.sparks.push({ mesh: spark, vel, life: 0.22, maxLife: 0.22 });
      }
    }

    _spawnImpactDecal(point, normal) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x1c1917,
        transparent: true,
        opacity: 0.72,
        depthWrite: false
      });
      const decal = new THREE.Mesh(new THREE.CircleGeometry(0.075, 8), mat);
      decal.position.copy(point).addScaledVector(normal, 0.014);
      decal.lookAt(point.clone().add(normal));
      this.scene.add(decal);
      this.decals.push({ mesh: decal, life: 6.0, maxLife: 6.0 });
      if (this.decals.length > 24) {
        const old = this.decals.shift();
        this.scene.remove(old.mesh);
        old.mesh.geometry.dispose();
        old.mesh.material.dispose();
      }
    }

    _spawnShellCasing(shooter) {
      if (this.casings.length > 18) return;
      const geo = new THREE.CylinderGeometry(0.011, 0.011, 0.042, 6);
      const mat = new THREE.MeshStandardMaterial({ color: 0xeab308, metalness: 0.85, roughness: 0.3 });
      const mesh = new THREE.Mesh(geo, mat);
      const offset = new THREE.Vector3(0.24, -0.14, -0.35).applyEuler(shooter.camera.rotation);
      mesh.position.copy(shooter.camera.position).add(offset);
      const eject = new THREE.Vector3(2.4 + Math.random(), 1.8 + Math.random(), -0.5).applyEuler(
        shooter.camera.rotation
      );
      this.scene.add(mesh);
      this.casings.push({ mesh, vel: eject, life: 0.9 });
    }

    _updateEffects(dt) {
      for (let i = this.tracers.length - 1; i >= 0; i--) {
        const t = this.tracers[i];
        t.life -= dt;
        if (t.life <= 0) {
          this.scene.remove(t.line);
          t.line.geometry.dispose();
          t.line.material.dispose();
          this.tracers.splice(i, 1);
        } else {
          t.line.material.opacity = t.life / t.maxLife;
        }
      }

      for (let i = this.sparks.length - 1; i >= 0; i--) {
        const s = this.sparks[i];
        s.life -= dt;
        if (s.life <= 0) {
          this.scene.remove(s.mesh);
          s.mesh.geometry.dispose();
          s.mesh.material.dispose();
          this.sparks.splice(i, 1);
        } else {
          s.vel.y -= 12 * dt;
          s.mesh.position.addScaledVector(s.vel, dt);
          s.mesh.material.opacity = s.life / s.maxLife;
        }
      }

      for (let i = this.casings.length - 1; i >= 0; i--) {
        const c = this.casings[i];
        c.life -= dt;
        if (c.life <= 0) {
          this.scene.remove(c.mesh);
          c.mesh.geometry.dispose();
          c.mesh.material.dispose();
          this.casings.splice(i, 1);
        } else {
          c.vel.y -= 16 * dt;
          c.mesh.position.addScaledVector(c.vel, dt);
          c.mesh.rotation.x += 18 * dt;
          c.mesh.rotation.z += 12 * dt;
          if (c.mesh.position.y < 0.03) {
            c.mesh.position.y = 0.03;
            c.vel.y = Math.abs(c.vel.y) * 0.42;
            c.vel.x *= 0.65;
            c.vel.z *= 0.65;
          }
        }
      }

      for (let i = this.decals.length - 1; i >= 0; i--) {
        const d = this.decals[i];
        d.life -= dt;
        if (d.life <= 0) {
          this.scene.remove(d.mesh);
          d.mesh.geometry.dispose();
          d.mesh.material.dispose();
          this.decals.splice(i, 1);
        } else if (d.life < 1.2) {
          d.mesh.material.opacity = (d.life / 1.2) * 0.72;
        }
      }

      // Animate eliminated soldier collapse and fade HUD hit/damage indicators during RoundOver
      [1, 2].forEach((id) => {
        const p = this.players[id];
        if (p.isDead && p.deathCollapse < 1) {
          p.deathCollapse = Math.min(1, p.deathCollapse + dt * 4.5);
          p.bodyGroup.rotation.x = -p.deathCollapse * (Math.PI * 0.48);
          p.bodyGroup.position.y = Math.max(0.22, p.pos.y * (1 - p.deathCollapse * 0.5));
          p.muzzleLight.intensity = 0;
        }
        if (this.state.phase === 'roundOver' && (p.damageFlashTimer > 0 || p.hitmarkerTimer > 0)) {
          p.damageFlashTimer = Math.max(0, p.damageFlashTimer - dt);
          p.hitmarkerTimer = Math.max(0, p.hitmarkerTimer - dt);
          this._syncHUD(id, 0);
        }
      });
    }

    _syncScoreboard() {
      this.ui.scoreP1.textContent = String(this.state.scores[1]);
      this.ui.scoreP2.textContent = String(this.state.scores[2]);
      this.ui.roundLabel.textContent = `ROUND ${this.state.roundNumber} · BEST OF 5`;
      this.ui.pipsP1.forEach((pip, idx) => pip.classList.toggle('is-won', idx < this.state.scores[1]));
      this.ui.pipsP2.forEach((pip, idx) => pip.classList.toggle('is-won', idx < this.state.scores[2]));
    }

    _syncHUD(id, speedRatio = 0) {
      const p = this.players[id];
      const h = this.ui[id === 1 ? 'p1' : 'p2'];

      h.hpBar.style.width = `${p.hp}%`;
      if (h.hpTrail) h.hpTrail.style.width = `${p.hp}%`;
      h.hpText.textContent = `${p.hp}`;
      h.hpBar.classList.toggle('is-mid', p.hp > 30 && p.hp <= 60);
      h.hpBar.classList.toggle('is-low', p.hp <= 30);

      h.armorBar.style.width = `${p.armor}%`;
      if (h.armorText) h.armorText.textContent = `${p.armor}`;

      h.ammoMag.textContent = `${p.magAmmo}`;
      h.ammoRes.textContent = `${p.reserveAmmo}`;
      h.ammoMag.classList.toggle('is-low', p.magAmmo <= 6);

      h.reloadBarWrap.classList.toggle('hidden', !p.isReloading);
      if (p.isReloading) {
        const pct = Math.min(100, Math.max(0, (1 - p.reloadTimer / RELOAD_DURATION) * 100));
        h.reloadBar.style.width = `${pct}%`;
      }

      h.flash.style.opacity = p.damageFlashTimer > 0 ? (p.damageFlashTimer / 0.28) * 0.65 : 0;
      h.hitmarker.classList.toggle('hidden', p.hitmarkerTimer <= 0);
      h.hitmarker.classList.toggle('is-crit', p.hitmarkerHeadshot);

      // Live dynamic crosshair expansion from movement + jump + spray recoil, tightened on ADS
      const spreadScale =
        (1 + speedRatio * 0.35 + (!p.isGrounded ? 0.45 : 0) + p.sprayHeat * 0.42) *
        THREE.MathUtils.lerp(1.0, 0.7, p.adsAmount);
      h.crosshair.style.transform = `translate(-50%, -50%) scale(${spreadScale.toFixed(3)})`;
    }

    _loop() {
      requestAnimationFrame(() => this._loop());
      const dt = Math.min(this.clock.getDelta(), 0.05);

      if (this.arena.motes) {
        this.arena.motes.rotation.y += dt * 0.015;
      }

      if (this.state.phase === 'lobby') {
        const t = this.clock.elapsedTime * 0.22;
        this.players[1].camera.position.set(Math.cos(t) * 19, 8.8, Math.sin(t) * 19);
        this.players[1].camera.lookAt(0, 1.5, 0);
        this.players[2].camera.position.set(Math.cos(t + Math.PI) * 19, 8.8, Math.sin(t + Math.PI) * 19);
        this.players[2].camera.lookAt(0, 1.5, 0);
      } else if (this.state.phase === 'playing') {
        this._updatePlayer(1, dt);
        this._updatePlayer(2, dt);
        this._updateEffects(dt);
      } else if (this.state.phase === 'roundOver') {
        this._updateEffects(dt);
        this.state.roundBannerTimer -= dt;
        const sec = Math.max(1, Math.ceil(this.state.roundBannerTimer));
        this.ui.roundBannerSub.textContent = `NEXT ROUND IN ${sec}s...`;
        if (this.state.roundBannerTimer <= 0) {
          this.state.roundNumber += 1;
          this.state.phase = 'playing';
          this._resetPositions();
          this._syncScoreboard();
          this._syncOverlays();
        }
      }

      const w = window.innerWidth;
      const h = window.innerHeight;
      const halfW = Math.floor(w / 2);

      this.renderer.setViewport(0, 0, halfW, h);
      this.renderer.setScissor(0, 0, halfW, h);
      this.renderer.render(this.scene, this.players[1].camera);

      this.renderer.setViewport(halfW, 0, w - halfW, h);
      this.renderer.setScissor(halfW, 0, w - halfW, h);
      this.renderer.render(this.scene, this.players[2].camera);
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    // Allow Android WebView to commit its initial layout/paint transaction before compiling WebGL shaders
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        new DustDuelGame();
      });
    });
  });
})();
