import { useEffect, useMemo, useRef, useState } from 'react';
import type { Category } from '../types';

/**
 * The painted interiors. Each category is drawn procedurally in WebGL (no image asset to ship or
 * fail to load): a gradient "room shell" with a window band, a floor band and category props.
 * Colors are muted to sit next to KanKan's paper-and-ink palette.
 */
export interface RoomPalette {
  sky: string;
  skyLow: string;
  wall: string;
  wallLow: string;
  floor: string;
  prop: string;
  propAlt: string;
  light: string;
  windowGlow: string;
}

export const ROOMS: Record<Category, RoomPalette> = {
  office: { sky: '#cfdde2', skyLow: '#e7eef0', wall: '#e8e3d8', wallLow: '#d6cec0', floor: '#c9bfae', prop: '#8fa6b8', propAlt: '#7c8b96', light: '#fff4d6', windowGlow: '#f4fbff' },
  home: { sky: '#d9d3e2', skyLow: '#efe7ea', wall: '#eadfd0', wallLow: '#d8c9b6', floor: '#b98c62', prop: '#a2653f', propAlt: '#7f7a6c', light: '#ffe9b8', windowGlow: '#fffaf0' },
  cafe: { sky: '#dde3d6', skyLow: '#f1ece0', wall: '#e9e0cc', wallLow: '#d5c7ac', floor: '#a98457', prop: '#8b5a3c', propAlt: '#6f7d62', light: '#ffdca0', windowGlow: '#fff8e6' },
  restaurant: { sky: '#c9ccd8', skyLow: '#e9e4dc', wall: '#e4d6c0', wallLow: '#cdbba0', floor: '#96704a', prop: '#a34a35', propAlt: '#5f6a4e', light: '#ffcf88', windowGlow: '#fff3d8' },
  gym: { sky: '#cdd8dc', skyLow: '#e9eff0', wall: '#dfe3e2', wallLow: '#c6cdcc', floor: '#a9aead', prop: '#6f7d84', propAlt: '#8a9399', light: '#f2fbff', windowGlow: '#f6fdff' },
  park: { sky: '#d3e2ea', skyLow: '#eef2e4', wall: '#cfe0c4', wallLow: '#a9c29a', floor: '#9fb08a', prop: '#6f8a58', propAlt: '#8a7a62', light: '#fff6cf', windowGlow: '#f7ffe8' },
  street: { sky: '#ccd6dd', skyLow: '#e6e2d8', wall: '#cfc5b2', wallLow: '#b4a894', floor: '#a29786', prop: '#7c6a52', propAlt: '#8d7d69', light: '#ffe8b0', windowGlow: '#fff5e0' },
  shop: { sky: '#d7dce3', skyLow: '#efeadf', wall: '#e6dcc6', wallLow: '#cfc2a6', floor: '#a8926e', prop: '#7c6a52', propAlt: '#a8553a', light: '#fff0c8', windowGlow: '#fffaea' },
  other: { sky: '#d8d8dd', skyLow: '#eeebe6', wall: '#e4e0d7', wallLow: '#ccc6ba', floor: '#b3a897', prop: '#8a8175', propAlt: '#9c9387', light: '#fff3d6', windowGlow: '#fdfaf3' }
};

const VERTEX = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAGMENT = `
precision mediump float;
varying vec2 vUv;
uniform vec2 uRes;
uniform float uYaw;
uniform float uTime;
uniform vec3 uSky;
uniform vec3 uSkyLow;
uniform vec3 uWall;
uniform vec3 uWallLow;
uniform vec3 uFloor;
uniform vec3 uProp;
uniform vec3 uPropAlt;
uniform vec3 uLight;
uniform vec3 uWindowGlow;
uniform float uPropStyle;

float hash(float n) { return fract(sin(n) * 43758.5453); }

void main() {
  // Equirectangular panorama: x is the yaw angle, y the pitch.
  float yaw = vUv.x * 6.2831853 + uYaw;
  float pitch = vUv.y * 3.1415926 - 1.5707963;

  vec3 col;
  if (pitch > 0.28) {
    col = mix(uWall, uWallLow, smoothstep(1.0, 0.28, pitch));
  } else if (pitch < -0.24) {
    col = mix(uFloor, uFloor * 0.82, smoothstep(-0.24, -1.4, pitch));
    float seam = step(0.02, fract(yaw * 3.6 + pitch * 4.0));
    col *= 0.97 + 0.03 * seam;
  } else {
    // window band around the room, brightest toward the horizon
    float band = smoothstep(0.28, 0.24, pitch) * smoothstep(-0.24, -0.18, pitch);
    col = mix(uWallLow, uSky, band);
    float shaft = smoothstep(0.6, 0.0, abs(fract(yaw * 0.7 + 0.12) - 0.5) * 2.0);
    col = mix(col, uSkyLow, band * 0.45);
    col += uWindowGlow * band * (0.06 + 0.05 * shaft);
  }

  // floor-to-wall skirting line
  col = mix(col, uWallLow * 0.86, smoothstep(0.02, 0.0, abs(pitch + 0.24)) * 0.9);

  // props: upright silhouettes on the horizon, repeated around the room
  if (pitch < 0.30 && pitch > -0.26) {
    float slot = floor((yaw + 3.1415926) / 6.2831853 * 12.0);
    float local = fract((yaw + 3.1415926) / 6.2831853 * 12.0);
    float height = 0.10 + 0.13 * hash(slot + uPropStyle);
    float width = 0.16 + 0.1 * hash(slot * 3.1 + uPropStyle);
    if (local > 0.5 - width * 0.5 && local < 0.5 + width * 0.5 && pitch < -0.24 + height) {
      col = mix(uProp, uPropAlt, step(0.5, hash(slot * 7.7)));
      col *= 0.92 + 0.08 * smoothstep(0.0, 1.0, local);
    }
  }

  // warm ceiling lights repeated around the room
  if (pitch > 0.12 && pitch < 0.30) {
    float lamp = smoothstep(0.06, 0.0, abs(fract(yaw * 2.0) - 0.5) * 0.32);
    float band = smoothstep(0.30, 0.18, abs(pitch - 0.21));
    col += uLight * lamp * band * 0.35;
  }

  // gentle vignette and a slow breathing light so the room does not look frozen
  vec2 p = vUv - 0.5;
  float vig = smoothstep(0.78, 0.32, length(p * vec2(1.0, 1.15)));
  col *= 0.86 + 0.14 * vig;
  col *= 0.985 + 0.015 * sin(uTime * 0.6);

  gl_FragColor = vec4(col, 1.0);
}`;

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) ?? 'shader compile failed');
  }
  return shader;
}

interface Props {
  category: Category;
  /** Scene playing now, e.g. 'coffee'; drives the prop variant and a small camera nudge. */
  scene: string;
  reduced?: boolean;
  className?: string;
}

/** The 360° room. Drag to look around; it drifts slowly on its own when idle. */
export function Room360({ category, scene, reduced, className }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const palette = useMemo(() => ROOMS[category] ?? ROOMS.other, [category]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
    if (!gl) { setFailed(true); return; }

    let program: WebGLProgram;
    try {
      program = gl.createProgram()!;
      gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
      gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('link failed');
    } catch {
      setFailed(true);
      return;
    }

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

    const attr = gl.getAttribLocation(program, 'aPos');
    const uniforms = {
      res: gl.getUniformLocation(program, 'uRes'),
      yaw: gl.getUniformLocation(program, 'uYaw'),
      time: gl.getUniformLocation(program, 'uTime'),
      sky: gl.getUniformLocation(program, 'uSky'),
      skyLow: gl.getUniformLocation(program, 'uSkyLow'),
      wall: gl.getUniformLocation(program, 'uWall'),
      wallLow: gl.getUniformLocation(program, 'uWallLow'),
      floor: gl.getUniformLocation(program, 'uFloor'),
      prop: gl.getUniformLocation(program, 'uProp'),
      propAlt: gl.getUniformLocation(program, 'uPropAlt'),
      light: gl.getUniformLocation(program, 'uLight'),
      windowGlow: gl.getUniformLocation(program, 'uWindowGlow'),
      propStyle: gl.getUniformLocation(program, 'uPropStyle')
    };
    const propStyle = Math.max(0, Object.keys(ROOMS).indexOf(category)) / 9;

    let yaw = 0;
    let targetYaw = 0;
    let dragging = false;
    let lastX = 0;
    let frame = 0;
    let visible = true;
    const started = performance.now();

    const setColor = (loc: WebGLUniformLocation | null, hex: string) => {
      if (loc) gl.uniform3fv(loc, hexToRgb(hex));
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      const w = Math.round(canvas.clientWidth * dpr);
      const h = Math.round(canvas.clientHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    };

    const render = (now: number) => {
      if (!visible) { frame = requestAnimationFrame(render); return; }
      resize();
      const t = reduced ? 0 : (now - started) / 1000;
      if (!dragging && !reduced) targetYaw += 0.00022;
      yaw += (targetYaw - yaw) * 0.12;

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(attr);
      gl.vertexAttribPointer(attr, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(uniforms.res, canvas.width, canvas.height);
      gl.uniform1f(uniforms.yaw, yaw);
      gl.uniform1f(uniforms.time, t);
      gl.uniform1f(uniforms.propStyle, propStyle + (scene === 'rest' ? 0.5 : 0));
      setColor(uniforms.sky, palette.sky);
      setColor(uniforms.skyLow, palette.skyLow);
      setColor(uniforms.wall, palette.wall);
      setColor(uniforms.wallLow, palette.wallLow);
      setColor(uniforms.floor, palette.floor);
      setColor(uniforms.prop, palette.prop);
      setColor(uniforms.propAlt, palette.propAlt);
      setColor(uniforms.light, palette.light);
      setColor(uniforms.windowGlow, palette.windowGlow);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frame = requestAnimationFrame(render);
    };

    const onPointerDown = (e: PointerEvent) => {
      dragging = true; lastX = e.clientX;
      canvas.setPointerCapture?.(e.pointerId);
      canvas.style.cursor = 'grabbing';
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      targetYaw -= (e.clientX - lastX) * 0.006;
      lastX = e.clientX;
    };
    const onPointerUp = () => { dragging = false; canvas.style.cursor = 'grab'; };
    const onVisibility = () => { visible = document.visibilityState === 'visible'; };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    document.addEventListener('visibilitychange', onVisibility);
    canvas.style.cursor = 'grab';
    frame = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(frame);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      document.removeEventListener('visibilitychange', onVisibility);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    };
  }, [category, palette, scene, reduced]);

  if (failed) return <RoomFallback category={category} className={className} />;

  return (
    <div className={'mol-room360 ' + (className ?? '')}>
      <canvas ref={canvasRef} aria-label={category} role="img" />
      {scene !== 'idle' && <div className={'mol-room-scene scene-' + scene} aria-hidden="true" />}
    </div>
  );
}

/** Static painted version of the same room, used when WebGL is unavailable. */
export function RoomFallback({ category, className }: { category: Category; className?: string }) {
  const p = ROOMS[category] ?? ROOMS.other;
  return (
    <div
      className={'mol-room360 mol-room-fallback ' + (className ?? '')}
      role="img"
      aria-label={category}
      style={{
        background: `linear-gradient(180deg, ${p.wall} 0%, ${p.wallLow} 38%, ${p.skyLow} 46%, ${p.sky} 52%, ${p.wallLow} 58%, ${p.floor} 100%)`
      }}
    >
      <div className="mol-fallback-props" style={{ background: `linear-gradient(90deg, ${p.prop}, ${p.propAlt}, ${p.prop}, ${p.propAlt})` }} />
      <div className="mol-fallback-light" style={{ background: p.light }} />
    </div>
  );
}