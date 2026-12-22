import * as THREE from "three"

// Sample the actual selected objects once, including their placement in a set.
// The shader uses the unscaled vertices to join each outline to the common hinge.
// No readback, user image, second render target or per-frame buffer is needed.
export function giftLight(gifts: THREE.Group) {
  const meshes: THREE.Mesh[] = []
  gifts.updateMatrixWorld(true)
  gifts.traverse((object) => {
    if (
      object instanceof THREE.Mesh &&
      object.geometry.getAttribute("position")?.count
    )
      meshes.push(object)
  })
  const count = meshes.length ? 182 : 0
  const points = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
  const seeds = new THREE.BufferAttribute(new Float32Array(count), 1)
  const pos = new THREE.Vector3()
  for (let i = 0; i < count; i++) {
    const mesh = meshes[i % meshes.length]
    const vertices = mesh.geometry.getAttribute("position")
    const seed = (i * 0.61803399 + 0.13) % 1
    pos
      .fromBufferAttribute(vertices, Math.floor(vertices.count * seed))
      .applyMatrix4(mesh.matrixWorld)
    points.setXYZ(i, pos.x, pos.y, pos.z)
    seeds.setX(i, (i * 0.75487767 + 0.61) % 1)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute("position", points)
  geometry.setAttribute("seed", seeds)
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    uniforms: {
      hinge: { value: new THREE.Vector3() },
      foot: { value: new THREE.Vector3() },
      yaw: { value: 0 },
      frame: { value: 0 },
      pixel: { value: 1 },
      extent: { value: 1 },
    },
    vertexShader: `
      uniform vec3 hinge, foot;
      uniform float frame, pixel, extent, yaw;
      attribute float seed;
      varying float power;
      varying float cool;
      void main(){
        float p=smoothstep(.32*seed,.67+.32*seed,frame);
        float s=sin(yaw), c=cos(yaw);
        vec3 anchor=position*extent;
        anchor.xz=mat2(c,-s,s,c)*anchor.xz;
        vec3 spot=mix(foot+anchor,hinge,p);
        float bow=sin(p*3.141593);
        float curl=seed*31.42+p*3.6;
        cool=step(0.,anchor.x);
        spot+=vec3(.19*cos(curl)+(cool-.5)*.37, .19+.09*sin(2.*curl),.21*sin(curl))*bow;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(spot,1.);
        power=bow*(.39+.61*fract(seed*29.));
        gl_PointSize=clamp(power*pixel*4./gl_Position.w,1.,34.);
      }`,
    fragmentShader: `
      varying float power;
      varying float cool;
      void main(){
        vec2 q=gl_PointCoord-.5;
        float r=dot(q,q);
        vec3 tint=mix(vec3(1.,.46,.15),vec3(.33,.73,1.),cool);
        gl_FragColor=vec4(tint+.5*exp(-110.*r),power*(exp(-85.*r)+.25*exp(-14.*r)));
      }`,
  })
  const dust = new THREE.Points(geometry, material)
  dust.name = "gift-to-wings"
  dust.frustumCulled = false
  return {
    dust,
    update(time: number, hinge: THREE.Vector3, pixel: number) {
      const outward = time < 5
      const frame = outward ? (time - 1.27) / 2.25 : (8.96 - time) / 2.55
      dust.visible = frame > 0 && frame < 1
      if (!dust.visible) return
      const u = material.uniforms
      u.frame.value = frame
      u.foot.value.copy(gifts.position)
      u.hinge.value.copy(hinge)
      u.yaw.value = gifts.rotation.y
      u.pixel.value = pixel
      u.extent.value = outward ? 0.76 : 1
    },
  }
}
