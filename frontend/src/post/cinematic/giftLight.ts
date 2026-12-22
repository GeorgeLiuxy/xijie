import * as THREE from "three"

// Sample the actual selected objects once, including their placement in a set.
// The shader uses the unscaled vertices to join each outline to the common hinge.
// No readback, user image, second render target or per-frame buffer is needed.
export function giftLight(gifts: THREE.Group, calm = false) {
  const meshes: THREE.Mesh[] = []
  const sources: THREE.Vector3[] = []
  gifts.updateMatrixWorld(true)
  gifts.traverse((object) => {
    if (object.name === "first-light")
      sources.push(new THREE.Vector3().setFromMatrixPosition(object.matrixWorld))
    if (
      object instanceof THREE.Mesh &&
      object.geometry.getAttribute("position")?.count
    )
      meshes.push(object)
  })
  const samples = meshes.length ? 182 : 0
  const count = samples + sources.length
  const points = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
  const seeds = new THREE.BufferAttribute(new Float32Array(count), 1)
  const pos = new THREE.Vector3()
  for (let i = 0; i < samples; i++) {
    const mesh = meshes[i % meshes.length]
    const vertices = mesh.geometry.getAttribute("position")
    const seed = (i * 0.61803399 + 0.13) % 1
    pos
      .fromBufferAttribute(vertices, Math.floor(vertices.count * seed))
      .applyMatrix4(mesh.matrixWorld)
    points.setXYZ(i, pos.x, pos.y, pos.z)
    seeds.setX(i, (i * 0.75487767 + 0.61) % 1)
  }
  // Negative seeds identify the single glint that leads each object. Use the
  // same buffer and shader as the trailing light, also for a mixed parcel.
  sources.forEach(({ x, y, z }, i) => {
    points.setXYZ(samples + i, x, y, z)
    seeds.setX(samples + i, -1)
  })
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
      rise: { value: 0 },
      glint: { value: 0 },
    },
    vertexShader: `
      uniform vec3 hinge, foot;
      uniform float frame, pixel, extent, yaw, rise, glint;
      attribute float seed;
      varying float power;
      varying float cool;
      varying float lead;
      void main(){
        lead=seed<0.?1.:0.;
        float p=lead>.5?rise:smoothstep(.32*seed,.67+.32*seed,frame);
        float s=sin(yaw), c=cos(yaw);
        vec3 anchor=position*extent;
        anchor.xz=mat2(c,-s,s,c)*anchor.xz;
        vec3 spot=mix(foot+anchor,hinge,p);
        float bow=sin(p*3.141593);
        float curl=seed*31.42+p*3.6;
        cool=lead>.5?0.:step(0.,anchor.x);
        if(lead>.5)
          spot+=vec3(-.12,.08,.12)*bow;
        else
          spot+=vec3(.19*cos(curl)+(cool-.5)*.37, .19+.09*sin(2.*curl),.21*sin(curl))*bow;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(spot,1.);
        power=bow*(.39+.61*fract(seed*29.));
        if(lead>.5) power=glint;
        gl_PointSize=clamp(power*pixel*(4.+lead*10.)/gl_Position.w,1.,48.);
      }`,
    fragmentShader: `
      varying float power;
      varying float cool;
      varying float lead;
      void main(){
        vec2 q=gl_PointCoord-.5;
        float r=dot(q,q);
        if(lead>.5){
          vec2 rays=abs(q);
          float star=1.-smoothstep(.0,.105,sqrt(rays.x*rays.y)+.18*length(q));
          gl_FragColor=vec4(1.,.85,.5,power*(star+.66*exp(-105.*r)+.17*exp(-15.*r)));
          return;
        }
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
      dust.visible = frame < 1 && (frame > 0 || (outward && sources.length > 0 && frame > -0.46))
      if (!dust.visible) return
      const u = material.uniforms
      // The feature glint belongs only to departure. On return the light
      // scatters over the object, leaving the final photo unobscured.
      u.frame.value = frame
      u.foot.value.copy(gifts.position)
      u.hinge.value.copy(hinge)
      u.yaw.value = gifts.rotation.y
      u.pixel.value = pixel
      u.extent.value = outward ? 0.76 : 1
      // The still opening shows the source and open wings together. With
      // motion the same spark leaves the object and leads into the hinge.
      u.rise.value = calm ? 0 : THREE.MathUtils.smoothstep(time, 0.65, 1.31)
      u.glint.value = outward
        ? THREE.MathUtils.smoothstep(time, 0.24, 0.58) *
          (1 - THREE.MathUtils.smoothstep(time, 1.34, 1.61))
        : 0
    },
  }
}
