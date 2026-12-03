/**
 * THE LAYOUT VIEW'S ONE PROGRAM (layout-gl.ts), as the layout spike measured it
 * (MyGo style): every op is an instanced quad; the fragment shader computes the
 * coverage of rounded rects, borders and blurred shadows from signed distances,
 * tints glyph coverage from the atlas, and samples images, gradients and ROI
 * video. Scrolling only changes the per-group offset uniforms.
 *
 * One instance is STRIDE floats: rect, radii, color, color2, widths, uv, clip,
 * params (kind, group, alpha, 0), cast (the box a shadow belongs to / an image's clip box).
 */

export const STRIDE = 36

/** Instance kinds as the shader reads params.x. */
export const KIND = { fill: 0, border: 1, shadow: 2, glyph: 3, color: 4, texture: 5, hatch: 6 } as const

const VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 aRect; layout(location=1) in vec4 aRadii; layout(location=2) in vec4 aColor;
layout(location=3) in vec4 aColor2; layout(location=4) in vec4 aWidths; layout(location=5) in vec4 aUV;
layout(location=6) in vec4 aClip; layout(location=7) in vec4 aParams; layout(location=8) in vec4 aCast;
uniform vec2 uView; uniform float uScale; uniform vec2 uOff[32];
out vec2 vP; out vec2 vUV;
flat out vec4 vRect, vRadii, vColor, vColor2, vWidths, vClip, vParams, vCast;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  float kind = aParams.x;
  vec4 q = aRect;
  if (kind < 2.5) {
    float grow = 1.0 / uScale + (kind > 1.5 ? 3.0 * aWidths.x : 0.0);
    q = (kind > 1.5 && aWidths.y > 0.5) ? aCast : vec4(aRect.xy - grow, aRect.zw + 2.0 * grow);
  }
  vec2 p = q.xy + corner * q.zw;
  vP = p;
  vUV = mix(aUV.xy, aUV.zw, (p - aRect.xy) / max(aRect.zw, vec2(1e-6)));
  vec2 dev = (p + uOff[int(aParams.y)]) * uScale;
  gl_Position = vec4(dev / uView * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
  vRect = aRect; vRadii = aRadii; vColor = aColor; vColor2 = aColor2; vWidths = aWidths; vClip = aClip; vParams = aParams; vCast = aCast;
}`

const FS = `#version 300 es
precision highp float;
in vec2 vP; in vec2 vUV;
flat in vec4 vRect, vRadii, vColor, vColor2, vWidths, vClip, vParams, vCast;
uniform sampler2D uTex; uniform float uScale;
out vec4 frag;
float sdRR(vec2 p, vec4 rect, vec4 radii) {
  vec2 h = rect.zw * 0.5; vec2 q = p - rect.xy - h;
  float r = q.x < 0.0 ? (q.y < 0.0 ? radii.x : radii.w) : (q.y < 0.0 ? radii.y : radii.z);
  r = min(r, min(h.x, h.y));
  vec2 d = abs(q) - h + r;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}
float cov(float d) { return clamp(0.5 - d * uScale, 0.0, 1.0); }
float erf_(float x) { float s = sign(x), a = abs(x); float t = 1.0 + (0.278393 + (0.230389 + 0.078108 * a * a) * a) * a; t *= t; return s - s / (t * t); }
void main() {
  if (vClip.z >= 0.0 && (vP.x < vClip.x || vP.y < vClip.y || vP.x > vClip.x + vClip.z || vP.y > vClip.y + vClip.w)) discard;
  float kind = vParams.x;
  vec4 c;
  if (kind < 0.5) {
    c = vColor * cov(sdRR(vP, vRect, vRadii));
  } else if (kind < 1.5) {
    vec4 w = vWidths;
    vec4 inner = vec4(vRect.x + w.w, vRect.y + w.x, vRect.z - w.w - w.y, vRect.w - w.x - w.z);
    vec4 ir = max(vRadii - vec4(max(w.x, w.w), max(w.x, w.y), max(w.z, w.y), max(w.z, w.w)), 0.0);
    float a = cov(sdRR(vP, vRect, vRadii));
    if (inner.z > 0.0 && inner.w > 0.0) a *= 1.0 - cov(sdRR(vP, inner, ir));
    c = vColor2 * a;
  } else if (kind < 2.5) {
    float sigma = max(vWidths.x, 0.01);
    float blurred = 0.5 - 0.5 * erf_(sdRR(vP, vRect, vRadii) / (sigma * 1.41421));
    float a = vWidths.y > 0.5 ? (1.0 - blurred) * cov(sdRR(vP, vCast, vRadii)) : blurred * (1.0 - cov(sdRR(vP, vCast, vRadii)));
    c = vColor * a;
  } else if (kind < 3.5) {
    c = vColor * texture(uTex, vUV).a;
  } else if (kind < 4.5) {
    c = texture(uTex, vUV);
  } else if (kind < 5.5) {
    c = texture(uTex, vUV) * cov(sdRR(vP, vCast, vRadii));
  } else {
    float s = step(0.5, fract((vP.x + vP.y) / 14.0));
    c = mix(vec4(0.93, 0.94, 0.95, 1.0), vec4(0.88, 0.89, 0.91, 1.0), s);
  }
  frag = c * vParams.z;
}`

export interface Program {
  readonly program: WebGLProgram
  readonly uView: WebGLUniformLocation | null
  readonly uScale: WebGLUniformLocation | null
  readonly uOff: WebGLUniformLocation | null
  readonly uTex: WebGLUniformLocation | null
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('WebGL made no shader')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'the layout shader did not compile')
  return shader
}

export function createProgram(gl: WebGL2RenderingContext): Program {
  const program = gl.createProgram()
  if (!program) throw new Error('WebGL made no program')
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VS))
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FS))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'the layout program did not link')
  gl.useProgram(program)
  const at = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(program, name)
  return { program, uView: at('uView'), uScale: at('uScale'), uOff: at('uOff'), uTex: at('uTex') }
}
