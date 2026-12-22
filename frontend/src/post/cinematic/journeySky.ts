import * as THREE from "three"
import type { WorldId } from "../../i18n"

// Use the bundled, public panoramas only. Neither a user photo nor their
// name, message, account or receipt number is drawn to the capture canvas.
export function journeySky(
  world: WorldId,
  url: string,
  night: boolean,
  redraw: () => void,
) {
  const color =
    world === "tide" ? 0x276675 : world === "isles" ? 0x655789 : 0xa46742
  const accents = new THREE.Color(color).multiplyScalar(night ? 0.42 : 1)
  const uniforms = {
    art: { value: null as THREE.Texture | null },
    angle: {
      value: world === "courtyard" ? 0.461 : world === "tide" ? 0.416 : 0.5,
    },
    // Frame the tide scene so the dip is over open water, clear of the boat
    // and the steps. This affects only the replay, never the user's panorama.
    horizon: { value: world === "tide" ? 0.595 : 0.64 },
    focus: { value: 0 },
    enter: { value: 0 },
    sunset: { value: accents },
    available: { value: 0 },
    evening: { value: night ? 1 : 0 },
  }
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(40, 64, 36),
    new THREE.ShaderMaterial({
      uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      toneMapped: false,
      vertexShader: `
      varying vec3 direction;
      void main(){
        direction=position;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }
    `,
      fragmentShader: `
      varying vec3 direction;
      uniform sampler2D art;
      uniform vec3 sunset;
      uniform float angle,horizon,focus,enter,available,evening;
      void main(){
        vec3 look=normalize(direction);
        float latitude=asin(clamp(look.y,-1.,1.));
        float bearing=atan(look.x,-look.z);
        vec2 uv=vec2(fract(bearing*2.32/6.283185+angle+.014*enter),horizon+latitude*2.39/3.14159265);
        vec3 sky = mix(vec3(.01,.023,.05),sunset*1.2,exp(-7.*abs(look.y+.13)));
        float haze=.12+.73*focus;
        vec3 plate=texture2D(art,uv,haze*2.75).rgb;
        vec3 col=mix(sky,plate,available);
        float falloff=1.-smoothstep(.31,.88,length(look.xy));
        col *= (.85+.17*evening)*(.57+.43*falloff)*(.82-.51*focus);
        col += vec3(.003,.008,.016) + (.02+.1*focus)*sunset;
        gl_FragColor=vec4(col,1.);
        #include <colorspace_fragment>
      }`,
    }),
  )
  sky.renderOrder = -1
  let closed = false
  const texture = new THREE.TextureLoader().load(
    url,
    (image) => {
      if (closed) return
      image.colorSpace = THREE.SRGBColorSpace
      image.wrapS = THREE.RepeatWrapping
      uniforms.art.value = image
      uniforms.available.value = 1
      redraw()
    },
    undefined,
    () => {
      /* An offline viewer still has the coloured sky and all the geometry. */
    },
  )
  return {
    sky,
    uniforms,
    dispose() {
      closed = true
      texture.dispose()
    },
  }
}
