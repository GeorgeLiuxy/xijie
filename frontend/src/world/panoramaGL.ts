import { daylightWeights, radians, type Camera, type PanoramaKey } from './panoramaMath'

const vertex = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = p;
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`

const fragment = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 uv;
out vec4 color;
uniform sampler2D day, sunset, night, previous;
uniform vec4 eye;
uniform vec4 season; // spring, summer, autumn, winter. Zero keeps the painted exposure.
uniform vec4 passage; // outgoing scale, incoming scale, dissolve, defocus
uniform vec3 weights, north, south;
uniform float hour, seconds, fade, focalPixels;
uniform int scene;
// Approximate the separable Catmull-Rom kernel with five bilinear samples.
// Merge its two central weights on each axis, omit the four tiny corner
// weights and normalize so a flat colour is unchanged. Never sharpen a
// downsampled view or pay for the extra taps while the camera is moving.
vec3 exposure(sampler2D source, vec2 p) {
  vec2 size = vec2(textureSize(source, 0));
  float scale = focalPixels * 6.283185307 / size.x;
  if (scale <= 1.) return texture(source,p).rgb;
  vec2 at = p * size - .5;
  vec2 f = fract(at), g = 1. - f;
  vec2 outside0 = -.5 * f * g * g;
  vec2 outside3 = -.5 * g * f * f;
  vec2 middle = 1. - outside0 - outside3;
  vec2 start = floor(at) + .5;
  vec2 center = (start + f * (.5 + f * (2. - 1.5*f)) / middle) / size;
  vec2 lo = (start-1.) / size, hi = (start+2.) / size;
  vec3 c = texture(source, center).rgb;
  vec3 dx = outside0.x * (texture(source, vec2(lo.x,center.y)).rgb - c)
          + outside3.x * (texture(source, vec2(hi.x,center.y)).rgb - c);
  vec3 dy = outside0.y * (texture(source, vec2(center.x,lo.y)).rgb - c)
          + outside3.y * (texture(source, vec2(center.x,hi.y)).rgb - c);
  float total = 1. - (1.-middle.x)*(1.-middle.y);
  vec3 detail = (middle.y * dx + middle.x * dy) / total;
  return c + clamp(detail, -.045, .045);
}
vec3 sampleSky(vec2 p) {
  vec3 rgb = vec3(0.);
  if (weights.x > 0.) rgb += exposure(day,p) * weights.x;
  if (weights.y > 0.) rgb += exposure(sunset,p) * weights.y;
  if (weights.z > 0.) rgb += exposure(night,p) * weights.z;
  return rgb;
}
// Illuminate the existing material, keeping geometry and the sampling direction fixed.
vec3 light(vec3 rgb, vec2 p) {
  float x = p.x * 6.283185307, t = seconds;
  float luma = dot(rgb,vec3(.213,.715,.072));
  if (scene <= 1) {
    float surface = smoothstep(.57,.69,p.y) * (1.-smoothstep(.84,.94,p.y));
    if (scene == 1) surface = smoothstep(.51,.55,p.y) * (1.-smoothstep(.55,.61,p.y));
    float ripple = .5 + .5*sin(18.*x + 164.*p.y + t*1.3 + 1.8*sin(11.*x - t));
    float glint = smoothstep(.72,1.,ripple) * smoothstep(.25,.93,sin(31.*x-212.*p.y+t*.84));
    rgb += vec3(.075,.089,.11) * surface * (.35*ripple + glint) * smoothstep(.24,.72,luma);
    vec2 d = (p - (scene == 0 ? vec2(.51,.513) : vec2(.422,.44))) * vec2(2.,1.);
    float lamp = 1.-smoothstep(.005,.082,length(d));
    rgb += vec3(.038,.022,.006) * lamp * (.6*sin(2.5*t)+.4*sin(3.9*t));
  } else if (scene == 2) {
    // Soft, wind-driven dappling on the courtyard wall and table.
    float a = x + .009*sin(2.*x + t*.9) + .004*sin(t*1.4 + 18.*p.y);
    float shade = sin(43.*a + 98.*p.y + sin(19.*a)) * sin(28.*a - 187.*p.y);
    float sun = (1.-weights.z) * smoothstep(.34,.47,p.y) * smoothstep(.24,.65,luma);
    rgb *= 1. + vec3(.08,.071,.047) * sun * (smoothstep(-.3,.5,shade) - .5);
  } else if (scene == 3) {
    // A shallow bank of mist drifts below the horizon. All azimuth terms are periodic.
    float wind = x + t*.014;
    float bank = .54 + .021*sin(5.*wind) + .01*sin(11.*wind + t*.12);
    float veil = 1.-smoothstep(.008,.092,abs(p.y-bank));
    float air = .5 + .25*sin(14.*wind+53.*p.y) + .25*sin(7.*wind-91.*p.y);
    rgb = mix(rgb,mix(vec3(.94,.87,.99),vec3(.43,.5,.86),weights.z),.115*air*veil);
  }
  return rgb;
}
// Work in panorama space, after exposure blending. The light stays on the
// material when turning around and uses no extra texture taps or screen layers.
vec3 seasonalLight(vec3 rgb, vec2 p) {
  if (dot(season, season) == 0.) return rgb;
  float spring = season.x, summer = season.y, autumn = season.z, winter = season.w;
  float luma = dot(rgb, vec3(.213,.715,.072));
  float daylight = 1. - .62 * weights.z;
  float lit = smoothstep(.025,.48,luma) * (1.-.68*smoothstep(.66,.99,luma));
  float warm = smoothstep(.09,.36,rgb.r-rgb.b);
  float cool = smoothstep(.0,.27,rgb.b-rgb.r);

  // Reflected light: pearl, sea glass, amber and ice. Keep the darks deep
  // and preserve the warmth of the stove, boat lantern and station lights.
  vec3 bounce = spring * vec3(.065,.014,.035) + summer * vec3(-.068,.037,.025)
              + autumn * vec3(.108,.024,-.068) + winter * vec3(-.043,.036,.102);
  float chroma = .19*summer + .07*autumn - .13*spring - .34*winter;
  vec3 result = rgb + (rgb - luma) * chroma + bounce * lit * daylight;
  if (scene <= 1) {
    // The water reflects the colour overhead. A low bank of winter haze
    // sits at the crossing rather than floating over the cabin floor.
    float water = smoothstep(.50,.55,p.y) * (1. - smoothstep(.57,scene == 0 ? .95 : .62,p.y));
    float glass = max(cool, water * .76);
    vec3 reflection = spring * vec3(.045,.105,.021) + summer * vec3(-.065,.085,.02)
                    + autumn * vec3(.062,-.045,-.024) + winter * vec3(.0,.075,.092);
    result += reflection * glass * (.35 + .65*lit) * (.46 + .54*daylight);
    float bank = 1.-smoothstep(.0,.092,abs(p.y-.502));
    if (scene == 1) bank *= 1.-smoothstep(.56,.6,p.y);
    result = mix(result,vec3(.89,.95,1.),winter * bank * .38 * daylight);
  } else if (scene == 2 || scene == 3) {
    // Separate chlorophyll from timber and brick, retaining the brushwork
    // within the leaves. Only their light-facing edges catch bloom or frost.
    float leaf = smoothstep(.004,.08,rgb.g-mix(rgb.r,rgb.b,.3))
               * smoothstep(.025,.17,rgb.g-rgb.b) * (1.-smoothstep(.65,.86,luma));
    float tips = smoothstep(.15,.65,luma);
    vec3 bloom = luma * vec3(1.12,.9,.97) + vec3(.2,.085,.135) * daylight;
    vec3 frost = mix(vec3(luma),vec3(.86,.94,1.),(.27+.38*tips)*daylight);
    result += leaf * (
        spring * (.16+.72*tips) * (bloom-result)
      + summer * vec3(-.052,.075,.034) * lit
      + autumn * (vec3(1.41,.81,.46)*luma-result)
      + winter * (frost-result));
    if (scene == 3) {
      float cloud = (1.-smoothstep(.035,.18,abs(p.y-.48))) * lit;
      result += cloud * (spring*vec3(.081,.007,.037) + autumn*vec3(.068,.032,-.025)
                         + winter*vec3(.076,.085,.084)) * daylight;
    }
  }
  float lantern = warm * (1.-smoothstep(.74,.99,luma));
  return mix(result,rgb,.81*lantern);
}
void main() {
  bool crossing = fade < 1. && passage.x > 0.;
  const vec2 anchor = vec2(.54,.5);
  vec3 before = vec3(0.);
  if (crossing && passage.z < 1.) {
    vec2 at = anchor + (uv-anchor) / passage.x;
    vec2 offset = vec2(2.8 * passage.w) / vec2(textureSize(previous,0));
    before = .25 * (texture(previous,at+offset).rgb + texture(previous,at-offset).rgb
      + texture(previous,at+vec2(offset.x,-offset.y)).rgb + texture(previous,at+vec2(-offset.x,offset.y)).rgb);
    if (passage.z <= 0.) { color = vec4(before * (1. - .26 * passage.w), 1.); return; }
  }
  vec2 view = crossing ? anchor + (uv-anchor) / passage.y : uv;
  vec2 q = (view * 2. - 1.) * vec2(eye.w, 1.) * eye.z;
  float c = cos(eye.y), s = sin(eye.y);
  vec3 d = normalize(vec3(q.x, q.y*c+s, c-s*q.y));
  float x = fract(.5 + (atan(d.x,d.z)+eye.x)/6.283185307);
  float y = .5 - asin(clamp(d.y,-1.,1.))/3.141592654;
  vec2 p = vec2(x,y);
  vec3 rgb = sampleSky(p);
  if (crossing && passage.w > .1) {
    vec2 stepUV = vec2(1.55 * passage.w) / vec2(max(textureSize(day,0),max(textureSize(sunset,0),textureSize(night,0))));
    rgb = .4 * rgb + .15 * (sampleSky(p+stepUV) + sampleSky(p-stepUV)
      + sampleSky(p+vec2(stepUV.x,-stepUV.y)) + sampleSky(p+vec2(-stepUV.x,stepUV.y)));
  }
  float edge = min(x,1.-x);
  if (edge < .008) rgb = mix(rgb,sampleSky(vec2(1.-x,y)),.5*(1.-smoothstep(0.,.008,edge)));
  rgb = light(rgb,vec2(x,y));
  rgb = mix(y < .5 ? north : south, rgb, smoothstep(.001,.046,min(y,1.-y)));
  rgb = seasonalLight(rgb,p);
  rgb *= mix(vec3(.86,.89,.98),vec3(1.015,1.005,1.),.5+.5*sin((hour-6.)*.2617994));
  if (crossing) rgb = mix(before,rgb,passage.z) * (1. - .26 * passage.w);
  else if (fade < 1.) rgb = mix(texture(previous,uv).rgb,rgb,smoothstep(0.,1.,fade));
  color = vec4(rgb,1.);
}`

export function createPanoramaRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' })
  if (!gl) throw Error('WebGL2 unavailable')
  const program = gl.createProgram()
  if (!program) throw Error('Cannot allocate panorama shader')
  const textures: WebGLTexture[] = []
  const polarRows: number[][][] = []
  function dispose() {
    textures.forEach(texture => gl!.deleteTexture(texture))
    gl!.useProgram(null)
    gl!.deleteProgram(program)
  }
  try {
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(kind)
      if (!shader) throw Error('Cannot allocate shader')
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) ?? 'Shader link failed')
    gl.useProgram(program)
    const uniform = (name: string) => gl.getUniformLocation(program, name)
    const eye = uniform('eye'), weights = uniform('weights'), hour = uniform('hour'), seconds = uniform('seconds')
    const fade = uniform('fade'), scene = uniform('scene'), north = uniform('north'), south = uniform('south')
    const focalPixels = uniform('focalPixels')
    const passage = uniform('passage')
    const season = uniform('season')
    for (const name of ['day', 'sunset', 'night', 'previous']) {
      const texture = gl.createTexture()
      if (!texture) throw Error('Cannot allocate panorama texture')
      gl.uniform1i(uniform(name), textures.length)
      gl.activeTexture(gl.TEXTURE0 + textures.length)
      textures.push(texture)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE)
      for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.LINEAR)
    }
    // Reuse the three sky textures and a single screen-sized snapshot during scene changes.
    function releaseSnapshot() {
      gl!.activeTexture(gl!.TEXTURE3)
      gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, 1, 1, 0, gl!.RGBA, gl!.UNSIGNED_BYTE, null)
    }
    // Three resident RGBA exposures use 24 / 54 / 96 MiB, excluding decoded images.
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
    const budget = memory && memory <= 2 ? 2048 : memory && memory >= 8 ? 4096 : 3072
    let maxWidth = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), budget)
    return {
      dispose, releaseSnapshot,
      upload(key: PanoramaKey, images: (HTMLImageElement | undefined)[], capture: boolean, appendIndex?: number) {
        if (capture) {
          gl.activeTexture(gl.TEXTURE3)
          // The default framebuffer has no alpha channel. Requesting RGBA here fails on mobile WebGL.
          gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGB, 0, 0, canvas.width, canvas.height, 0)
        } else if (appendIndex === undefined) releaseSnapshot()
        const scratch = document.createElement('canvas')
        const ctx = scratch.getContext('2d', { willReadFrequently: true })
        if (!ctx) throw Error('Cannot prepare panorama')
        const uploadImages = (only?: number) => images.forEach((image, i) => {
          if (only !== undefined && i !== only) return
          if (!image) {
            // Inactive sampler units still need complete storage under WebGL2.
            gl.activeTexture(gl.TEXTURE0 + i)
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
            polarRows[i] = [[0,0,0], [0,0,0]]
            return
          }
          const { naturalWidth: w, naturalHeight: h } = image
          if (!w || w > 8192 || w !== 2 * h) throw Error('Expected a full sphere')
          scratch.width = 64
          scratch.height = 1
          polarRows[i] = [0, h - 1].map(y => {
            ctx.drawImage(image, 0, y, w, 1, 0, 0, 64, 1)
            const pixels = ctx.getImageData(0, 0, 64, 1).data
            const average = [0, 0, 0]
            for (let n = 0; n < pixels.length; n += 4) for (let j = 0; j < 3; j++) average[j] += pixels[n+j] / (64 * 255)
            return average
          })
          if (w > maxWidth) {
            scratch.width = maxWidth
            scratch.height = maxWidth / 2
            ctx.imageSmoothingQuality = 'high'
            ctx.drawImage(image, 0, 0, scratch.width, scratch.height)
          }
          gl.activeTexture(gl.TEXTURE0 + i)
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, w > maxWidth ? scratch : image)
        })
        uploadImages(appendIndex)
        const error = gl.getError()
        if (error === gl.OUT_OF_MEMORY && maxWidth > 2048 && images.some(img => img && img.naturalWidth > 2048)) {
          // A reported RAM tier does not guarantee available GPU memory. Release all
          // three large allocations before one smaller retry for this context.
          maxWidth = 2048
          for (let i = 0; i < 3; i++) {
            gl.activeTexture(gl.TEXTURE0 + i)
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
          }
          uploadImages()
        } else if (error !== gl.NO_ERROR) throw Error('Panorama upload failed')
        scratch.width = scratch.height = 1
        // Custom scenery has no known waterline, trees or lamps to animate.
        gl.uniform1i(scene, key === 'tide' ? 0 : key === 'cabin' ? 1 : key === 'courtyard' ? 2 : key === 'isles' ? 3 : 4)
        if (gl.getError() !== gl.NO_ERROR) throw Error('Panorama upload failed')
      },
      draw(camera: Camera, aspect: number, time: number, elapsed: number, transition: number, moving: boolean, crossing: boolean, seasons: number[]) {
        const w = daylightWeights(time)
        const pole = (row: number) => [0, 1, 2].map(channel => w.reduce((sum, weight, i) => sum + polarRows[i][row][channel] * weight, 0))
        gl.viewport(0, 0, canvas.width, canvas.height)
        const tanHalf = Math.tan(camera.fov * radians / 2)
        gl.uniform4f(eye, (camera.yaw % 360) * radians, camera.pitch * radians, tanHalf, aspect)
        gl.uniform1f(focalPixels, moving || transition < 1 ? 0 : canvas.height / (2 * tanHalf))
        gl.uniform3fv(weights, w)
        gl.uniform3fv(north, pole(0))
        gl.uniform3fv(south, pole(1))
        gl.uniform1f(hour, time)
        gl.uniform1f(seconds, elapsed)
        gl.uniform1f(fade, transition)
        gl.uniform4fv(season, seasons)
        if (transition < 1) {
          if (crossing) {
            const push = Math.min(1, transition * .925 / .275) ** 2
            const settle = Math.min(1, (1 - transition) * .925 / .65) ** 3
            const mix = Math.min(1, Math.max(0, (transition - .15) / .27))
            gl.uniform4f(passage, 1 + .24 * push, 1 + .075 * settle, mix * mix * (3 - 2 * mix), push * settle)
          } else gl.uniform4f(passage, 0, 0, 0, 0)
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      },
    }
  } catch (error) {
    dispose()
    throw error
  }
}
