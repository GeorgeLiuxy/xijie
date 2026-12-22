import * as THREE from 'three'
import { getGift } from '../../gifts/catalog'
import type { GiftDefinition } from '../../gifts/types'

type Material = THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial

// Small, lit sculptures sit inside the delivery scene. All detail is geometry
// or generated surface grain; these gifts do not contain billboard pictures.
export function createGiftEffects(items: { giftId: string; quantity: number }[]): THREE.Group {
  const root = new THREE.Group()
  root.name = 'delivered-gift-effects'

  function grain(kind: 'fabric' | 'wood' | 'rubber') {
    const side = 64, pixels = new Uint8Array(side * side * 4)
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const index = (y * side + x) * 4
      const noise = ((x * 37 + y * 71 + x * y * 11) % 31) / 31
      const value = kind === 'fabric' ? 104 + (x % 2) * 30 + (y % 2) * 25 + noise * 22
        : kind === 'wood' ? 120 + Math.sin(x * .8 + Math.sin(y * .12) * 1.5) * 37 + noise * 15
          : 120 + noise * 70
      pixels[index] = pixels[index + 1] = pixels[index + 2] = value
      pixels[index + 3] = 255
    }
    const texture = new THREE.DataTexture(pixels, side, side, THREE.RGBAFormat)
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping
    texture.magFilter = THREE.LinearFilter
    texture.needsUpdate = true
    return texture
  }

  const fabricGrain = grain('fabric'), woodGrain = grain('wood'), rubberGrain = grain('rubber')
  const materials = {
    paper: new THREE.MeshStandardMaterial({ color: 0xe6ddc6, roughness: .96, side: THREE.DoubleSide }),
    coral: new THREE.MeshStandardMaterial({ color: 0xe95324, roughness: .88, side: THREE.DoubleSide }),
    blue: new THREE.MeshStandardMaterial({ color: 0x8eafdf, roughness: .92, side: THREE.DoubleSide }),
    sea: new THREE.MeshStandardMaterial({ color: 0x13648d, roughness: .86 }),
    paperEdge: new THREE.MeshStandardMaterial({ color: 0xc2b69b, roughness: .92 }),
    ink: new THREE.MeshStandardMaterial({ color: 0x4f5d57, roughness: .9 }),
    red: new THREE.MeshStandardMaterial({ color: 0x9f302b, roughness: .83, bumpMap: rubberGrain, bumpScale: .006 }),
    seam: new THREE.MeshStandardMaterial({ color: 0xd8cdb4, roughness: .9 }),
    wood: new THREE.MeshStandardMaterial({ color: 0x8b6746, roughness: .86, bumpMap: woodGrain, bumpScale: .012 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x303c3d, roughness: .58, metalness: .67 }),
    bronze: new THREE.MeshStandardMaterial({ color: 0xb1925b, roughness: .4, metalness: .76 }),
    cotton: new THREE.MeshPhysicalMaterial({ color: 0x7c9187, roughness: .95, sheen: .65, sheenColor: 0xb3c3b3, bumpMap: fabricGrain, bumpScale: .009, side: THREE.DoubleSide }),
    stripe: new THREE.MeshPhysicalMaterial({ color: 0xddd6bd, roughness: .94, sheen: .55, bumpMap: fabricGrain, bumpScale: .005, side: THREE.DoubleSide }),
    green: new THREE.MeshStandardMaterial({ color: 0x465c35, roughness: .83, side: THREE.DoubleSide }),
    leaf: new THREE.MeshStandardMaterial({ color: 0x6b7b48, roughness: .79, side: THREE.DoubleSide }),
    teal: new THREE.MeshStandardMaterial({color:0x368b83,roughness:.77,side:THREE.DoubleSide,bumpMap:fabricGrain,bumpScale:.006}),
    ivory: new THREE.MeshStandardMaterial({color:0xf6d495,roughness:.8,side:THREE.DoubleSide,bumpMap:fabricGrain,bumpScale:.004}),
    indigo: new THREE.MeshStandardMaterial({color:0x514d95,roughness:.84,side:THREE.DoubleSide}),
    oak: new THREE.MeshStandardMaterial({color:0xca7944,roughness:.78,bumpMap:woodGrain,bumpScale:.009}),
    glaze: new THREE.MeshPhysicalMaterial({color:0x5aae96,roughness:.32,clearcoat:.56,side:THREE.DoubleSide}),
    berry: new THREE.MeshStandardMaterial({color:0xea685e,roughness:.73,side:THREE.DoubleSide,bumpMap:fabricGrain,bumpScale:.005}),
    amber: new THREE.MeshStandardMaterial({color:0xf6a92c,roughness:.55,metalness:.18}),
    flame: new THREE.MeshStandardMaterial({color:0xf5782c,emissive:0xed3d12,emissiveIntensity:1.27}),
    vinyl: new THREE.MeshStandardMaterial({color:0x22233b,roughness:.26,metalness:.42}),
    ceramic: new THREE.MeshPhysicalMaterial({ color: 0xbca98c, roughness: .4, clearcoat: .3 }),
    soil: new THREE.MeshStandardMaterial({ color: 0x443b2d, roughness: 1 }),
    petal: new THREE.MeshStandardMaterial({ color: 0xcfae9f, roughness: .72, side: THREE.DoubleSide }),
    petalLight: new THREE.MeshStandardMaterial({ color: 0xe6d4b8, roughness: .8, side: THREE.DoubleSide }),
    pollen: new THREE.MeshStandardMaterial({ color: 0xc59b48, roughness: .84 }),
    glow: new THREE.MeshStandardMaterial({ color: 0xffd8a1, emissive: 0xffb75e, emissiveIntensity: 2.1, roughness: .43 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0xd2ded1, roughness: .15, transparent: true, opacity: .24, metalness: .08, depthWrite: false, side: THREE.DoubleSide }),
    cell: new THREE.MeshStandardMaterial({ color: 0x72b8b1, emissive: 0x478d89, emissiveIntensity: .7, roughness: .39, metalness: .35 }),
  }
  const unitSphere = new THREE.SphereGeometry(1, 12, 8)

  function mesh(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: Material, x = 0, y = 0, z = 0) {
    const object = new THREE.Mesh(geometry, material)
    object.position.set(x, y, z)
    object.castShadow = true
    object.receiveShadow = true
    parent.add(object)
    return object
  }
  function box(parent: THREE.Object3D, width: number, height: number, depth: number, material: Material, x = 0, y = 0, z = 0) {
    return mesh(parent, new THREE.BoxGeometry(width, height, depth), material, x, y, z)
  }
  function ellipsoid(parent: THREE.Object3D, material: Material, position: number[], scale: number[]) {
    const object = mesh(parent, unitSphere, material, position[0], position[1], position[2])
    object.scale.set(scale[0], scale[1], scale[2])
    return object
  }
  function rod(parent: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3, radius: number, material: Material) {
    const delta = to.clone().sub(from)
    const object = mesh(parent, new THREE.CylinderGeometry(radius, radius, delta.length(), 8), material)
    object.position.copy(from).add(to).multiplyScalar(.5)
    object.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize())
    return object
  }
  function ring(parent: THREE.Object3D, radius: number, tube: number, material: Material, y: number) {
    const object = mesh(parent, new THREE.TorusGeometry(radius, tube, 6, 24), material, 0, y, 0)
    object.rotation.x = Math.PI / 2
    return object
  }

  const v = (x: number, y: number, z: number) => new THREE.Vector3(x,y,z)
  function tube(group: THREE.Group, material: Material, width: number, ...points: THREE.Vector3[]) {
    return mesh(group, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 28, width, 7), material)
  }
  function medallion(group: THREE.Group, radius: number, depth: number, material: Material, x: number, y: number, z: number) {
    const piece = mesh(group, new THREE.CylinderGeometry(radius, radius, depth, 36), material, x, y, z)
    piece.rotation.x = Math.PI/2
    return piece
  }
  function inlay(group: THREE.Group, radius: number, points: number, material: Material, x: number, y: number, z: number) {
    const shape = new THREE.Shape()
    for (let i=0;i<points*2;i++) {
      const a=i*Math.PI/points, r=i%2 ? radius*.34 : radius
      if (!i) shape.moveTo(0,r)
      else shape.lineTo(r*Math.sin(a),r*Math.cos(a))
    }
    shape.closePath()
    return mesh(group,new THREE.ExtrudeGeometry(shape,{depth:.004,bevelEnabled:false}),material,x,y,z)
  }
  function panel(group: THREE.Group, w: number, h: number, d: number, material: Material, x: number, y: number, z: number, r=.018) {
    const a=w/2, b=h/2
    const shape=new THREE.Shape()
    shape.moveTo(-a+r,-b)
    shape.lineTo(a-r,-b);shape.quadraticCurveTo(a,-b,a,-b+r)
    shape.lineTo(a,b-r);shape.quadraticCurveTo(a,b,a-r,b)
    shape.lineTo(-a+r,b);shape.quadraticCurveTo(-a,b,-a,b-r)
    shape.lineTo(-a,-b+r);shape.quadraticCurveTo(-a,-b,-a+r,-b)
    const piece=new THREE.ExtrudeGeometry(shape,{depth:d,bevelSize:.002,bevelThickness:.002,bevelSegments:2,curveSegments:4})
    return mesh(group,piece,material,x,y,z-d/2)
  }

  // A point on the model, in the coordinates of the part that owns it.
  // It has no geometry or material. The light follows the model's full pose.
  function glint(part: THREE.Group, x: number, y: number, z: number) {
    const source = new THREE.Object3D()
    source.name = 'first-light'
    source.position.set(x, y, z)
    part.add(source)
  }

  function wish(group: THREE.Group) {
    const {paper,indigo,bronze,red,glow}=materials
    panel(group,.31,.57,.012,paper,0,.4,0)
    panel(group,.263,.522,.004,indigo,0,.4,.01)
    inlay(group,.102,4,glow,0,.424,.015).scale.y=1.28
    glint(group, 0, .424, .023)
    inlay(group,.031,4,bronze,.072,.543,.015)
    inlay(group,.025,4,bronze,-.083,.327,.015)
    medallion(group,.027,.01,bronze,0,.617,.015)
    medallion(group,.012,.012,materials.dark,0,.617,.018)
    tube(group,red,.009,v(0,.617,.028),v(-.054,.708,.033),v(-.039,.763,.006),v(.022,.772,-.011),v(.057,.741,-.032),v(.046,.696,-.031),v(0,.617,-.018))
    tube(group,bronze,.006,v(-.105,.215,.018),v(-.052,.256,.018),v(.03,.205,.018),v(.099,.25,.018))
    ellipsoid(group,bronze,[0,.115,.01],[.03,.036,.022])
    for(let i=-2;i<=2;i++)rod(group,v(0,.115,.01),v(i*.019,.01,0),.007,red)
    group.rotation.z=-.11
  }

  function postmark(group: THREE.Group) {
    const {wood,bronze,paper,red,dark,coral}=materials
    // A real turned handle, with a small stamped envelope resting at its foot.
    const profile=[[0,.12],[.15,.12],[.15,.159],[.064,.18],[.056,.255],[.084,.3],
      [.104,.345],[.103,.384],[.091,.414],[.065,.435],[0,.439]].map(([r,h])=>new THREE.Vector2(r,h))
    mesh(group,new THREE.LatheGeometry(profile,28),wood,-.093,0,-.005)
    mesh(group,new THREE.CylinderGeometry(.153,.146,.041,32),dark,-.093,.103,-.005)
    mesh(group,new THREE.CylinderGeometry(.145,.142,.025,32),red,-.093,.072,-.005)
    for(const [r,y] of [[.147,.158],[.064,.196],[.065,.265]])ring(group,r,.008,bronze,y).position.x=-.093
    const card=new THREE.Group()
    group.add(card)
    panel(card,.27,.168,.01,paper,0,.085,0,.008)
    rod(card,v(-.129,.164,.01),v(0,.065,.01),.004,materials.paperEdge)
    rod(card,v(0,.065,.01),v(.129,.164,.01),.004,materials.paperEdge)
    mesh(card,new THREE.TorusGeometry(.053,.006,6,26),red,.056,.072,.014)
    inlay(card,.039,5,coral,.056,.072,.015)
    glint(card, .056, .072, .023)
    for (const y of [.035,.055]) box(card,.118,.006,.003,red,-.058,y,.012)
    card.position.set(.082,.007,.163)
    card.rotation.set(-.22,.09,.05)
    // Place the stamp on the same surface as the envelope.
    for(const part of group.children) if(part!==card)part.position.y-=.059
  }

  function satchel(group: THREE.Group) {
    const {teal,paper,bronze,wood,oak,dark,ivory}=materials
    tube(group,wood,.022,v(-.138,.37,0),v(-.135,.48,0),v(-.072,.566,0),v(.072,.566,0),v(.135,.48,0),v(.138,.37,0))
    panel(group,.57,.384,.173,teal,0,.20,0,.057)
    panel(group,.505,.306,.026,ivory,0,.198,.091,.048)
    panel(group,.563,.224,.029,teal,0,.281,.124,.048)
    for(const side of [-1,1]){
      const x=.224*side
      medallion(group,.013,.009,bronze,x,.34,.149)
      rod(group,v(side*.03,.19,.144),v(x,.19,.144),.004,paper)
    }
    panel(group,.091,.304,.015,wood,0,.232,.152,.023)
    panel(group,.124,.108,.014,bronze,0,.187,.172,.013)
    panel(group,.091,.075,.009,dark,0,.187,.185,.008)
    panel(group,.066,.065,.011,oak,0,.178,.193,.009)
    box(group,.012,.055,.012,bronze,0,.211,.202)
    glint(group, 0, .228, .211)
    panel(group,.114,.082,.006,paper,-.153,.206,.155,.006)
    for (const side of [-1,1]) rod(group,v(-.153+side*.05,.241,.162),v(-.153,.196,.162),.004,wood)
  }

  function ball(group: THREE.Group) {
    mesh(group, new THREE.SphereGeometry(.25, 28, 20), materials.red, 0, .25, 0)
    const points = Array.from({ length: 65 }, (_, index) => {
      const angle = index / 64 * Math.PI * 2
      const twist = Math.sin(angle * 2) * .7
      return new THREE.Vector3(.251 * Math.cos(angle), .251 * Math.sin(angle) * Math.cos(twist), .251 * Math.sin(angle) * Math.sin(twist))
    })
    const seam = mesh(group, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points, true), 64, .0035, 5, true), materials.seam, 0, .25, 0)
    seam.rotation.z = .42
    const valve = mesh(group, new THREE.CircleGeometry(.009, 8), materials.dark, 0, .25, .2505)
    valve.rotation.z = .2
  }

  function cushion(group: THREE.Group) {
    const {teal,ivory,amber}=materials
    // Both pieces of fabric meet on the same sewn edge. A depression around
    // the centre button pulls the stuffed faces inwards.
    function surface(u: number,l: number,sign: number) {
      const edge=Math.max(0,(1-u*u)*(1-l*l))
      const button=Math.exp(-(u*u+l*l)*23)
      const z=(.137-.079*button)*Math.sqrt(edge)
      return v(u*(.29+.033*l*l),l*(.227+.026*u*u),sign*z)
    }
    for (const side of [-1,1]) {
      const face = new THREE.PlaneGeometry(2,2,28,26)
      const vertices=face.attributes.position
      for (let i=0;i<vertices.count;i++){
        const p=surface(vertices.getX(i)*side,vertices.getY(i),side)
        vertices.setXYZ(i,p.x,p.y,p.z)
      }
      face.computeVertexNormals()
      mesh(group,face,teal)
      medallion(group,.037,.022,amber,0,0,side*.073)
      for (const d of [-1,1]) ellipsoid(group,materials.dark,[d*.013,0,side*.085],[.004,.004,.002])
    }
    // Stitch through the padded front and back in a single draw call.
    const thread: number[] = []
    for (const sign of [-1,1]) for (const edge of [-1,1]) {
      for (const horizontal of [true,false]) for (let i = 0; i < 11; i++) {
        const start = -.83 + i * .153
        const point = (u: number, w: number) => {
          const p = horizontal ? surface(u,w*edge,sign) : surface(w*edge,u,sign)
          p.z += sign * .003
          return p.toArray()
        }
        const a = point(start,.82), b = point(start+.091,.82)
        const c = point(start+.091,.86), d = point(start,.86)
        thread.push(...a,...b,...c,...c,...d,...a)
      }
    }
    const stitches = new THREE.BufferGeometry()
    stitches.setAttribute('position',new THREE.Float32BufferAttribute(thread,3))
    stitches.computeVertexNormals()
    mesh(group,stitches,ivory)
    glint(group, 0, .016, .091)
    const seam:THREE.Vector3[]=[]
    for(const [x,y] of [[1,1],[-1,1],[-1,-1],[1,-1]]) {
      for(let i=0;i<12;i++) {
        seam.push(x===y ? surface(x*(1-i/6),y,1) : surface(x,y*(1-i/6),1))
      }
      const corner=surface(x,y,1)
      ellipsoid(group,amber,corner.toArray(),[.014,.014,.014])
      rod(group,corner,v(x*.35,y*.28,0),.008,materials.oak)
    }
    mesh(group,new THREE.TubeGeometry(new THREE.CatmullRomCurve3(seam,true),80,.009,6,true),ivory)
    group.rotation.set(-.33,-.08,.135)
  }

  function umbrella(group: THREE.Group) {
    const { bronze, berry, ivory, wood }=materials
    rod(group,v(0,.102,0),v(0,.8,0),.012,bronze)
    tube(group,wood,.02,v(0,.2,0),v(0,.092,0),v(-.035,.032,0),v(-.086,.024,0),v(-.131,.06,0),v(-.14,.112,0))
    ellipsoid(group,bronze,[-.14,.112,0],[.021,.024,.021])
    for (let rib=0;rib<8;rib++) {
      // Bow the fabric out between each pair of curved, load-bearing ribs.
      const point=(u:number,t:number)=>{
        const a=(rib+u)*Math.PI/4
        const r=.395*Math.sin(t*1.48)
        const h=.762-.249*(1-Math.cos(t*1.48))+.037*Math.sin(Math.PI*u)*t*t
        return v(r*Math.cos(a),h,r*Math.sin(a))
      }
      const web=new THREE.PlaneGeometry(1,1,8,12)
      const pos=web.attributes.position
      for(let i=0;i<pos.count;i++){
        const p=point(pos.getX(i)+.5,.5-pos.getY(i))
        pos.setXYZ(i,p.x,p.y,p.z)
      }
      web.computeVertexNormals()
      mesh(group,web,rib%2 ? berry : ivory)
      tube(group,bronze,.004,...[0,.23,.46,.69,.92,1].map(t=>point(0,t)))
      rod(group,v(0,.445,0),point(0,.46),.004,bronze)
      ellipsoid(group,wood,point(0,1).toArray(),[.013,.018,.013])
      if (rib === 2) glint(group, ...point(0,1).toArray())
    }
    ellipsoid(group,wood,[0,.8,0],[.016,.026,.016])
    group.rotation.set(.06,-.08,-.19)
  }

  function cloth(group: THREE.Group, giftId: string) {
    if (giftId === 'cushion') { cushion(group); return }
    const width = giftId === 'camera-strap' ? .26 : .76
    const depth = .61
    const heightAt = (x: number, z: number) => .07 + Math.sin(x * 11 + z * 2) * .024 + Math.sin(z * 16) * .015 + .045 * Math.exp(-((x + .2) ** 2) * 48)
    const surface = new THREE.PlaneGeometry(width, depth, 28, 24)
    const points = surface.attributes.position
    for (let index = 0; index < points.count; index++) {
      const x = points.getX(index), z = points.getY(index)
      points.setXYZ(index, x, heightAt(x, z), z)
    }
    surface.computeVertexNormals()
    mesh(group, surface, materials.cotton)
    // Sewn bands follow the actual folds, rather than floating above a flat card.
    for (const x of [-width * .32, width * .32]) {
      const stripe = new THREE.PlaneGeometry(.028, depth - .025, 1, 24)
      const vertices = stripe.attributes.position
      for (let index = 0; index < vertices.count; index++) {
        const px = vertices.getX(index) + x, z = vertices.getY(index)
        vertices.setXYZ(index, px, heightAt(px, z) + .002, z)
      }
      stripe.computeVertexNormals()
      mesh(group, stripe, materials.stripe)
    }
    for (const sign of [-1, 1]) {
      const edge = Array.from({ length: 25 }, (_, index) => {
        const x = -width / 2 + index / 24 * width, z = sign * depth / 2
        return new THREE.Vector3(x, heightAt(x, z) + .002, z)
      })
      mesh(group, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(edge), 24, .004, 4), materials.stripe)
    }
    if (giftId === 'cloth') glint(group, width * .32, heightAt(width * .32, .13) + .008, .13)
    group.rotation.y = -.28
  }

  function flowers(group: THREE.Group) {
    const profile = [[.075, 0], [.11, .025], [.135, .13], [.095, .27], [.09, .3]].map(([radius, y]) => new THREE.Vector2(radius, y))
    mesh(group, new THREE.LatheGeometry(profile, 24), materials.glaze)
    ring(group,.125,.006,materials.ivory,.158)
    ring(group, .09, .008, materials.bronze, .3)
    for (let flower = 0; flower < 3; flower++) {
      const angle = flower * Math.PI * 2 / 3
      const head = new THREE.Vector3(Math.cos(angle) * .15, .59 + (flower === 1 ? .08 : 0), Math.sin(angle) * .12)
      rod(group, new THREE.Vector3(0, .2, 0), head, .008, materials.green)
      for (const side of [-1, 1]) {
        const leaf = ellipsoid(group, materials.leaf, [head.x * .5 + side * .05, .42, head.z * .5], [.075, .019, .035])
        leaf.rotation.z = side * .45
      }
      const blossom = new THREE.Group()
      blossom.position.copy(head)
      blossom.rotation.set(.82 + .18 * flower, .28 * (flower - 1), .23 * (flower - 1))
      group.add(blossom)
      for (let petal = 0; petal < 7; petal++) {
        const direction = petal / 7 * Math.PI * 2
        const petalMesh = ellipsoid(blossom, flower === 1 ? materials.petalLight : materials.berry, [Math.cos(direction) * .064, .006, Math.sin(direction) * .064], [.07, .022, .043])
        petalMesh.rotation.y = -direction
        petalMesh.rotation.z = Math.cos(direction) * -.2
      }
      ellipsoid(blossom, materials.pollen, [0, .025, 0], [.034, .025, .034])
      if (flower === 1) glint(blossom, 0, .054, 0)
    }
  }

  function plant(group: THREE.Group, feather = false) {
    if (!feather) {
      mesh(group, new THREE.CylinderGeometry(.15, .105, .21, 18), materials.ceramic, 0, .105, 0)
      mesh(group, new THREE.CylinderGeometry(.139, .139, .012, 18), materials.soil, 0, .207, 0)
      ring(group, .148, .011, materials.ceramic, .21)
    }
    for (let branch = 0; branch < (feather ? 1 : 3); branch++) {
      const angle = branch * Math.PI * 2 / 3
      const tip = new THREE.Vector3(Math.cos(angle) * .10, feather ? .67 : .54 + branch * .04, Math.sin(angle) * .08)
      const start = new THREE.Vector3(0, feather ? 0 : .2, 0)
      rod(group, start, tip, .008, feather ? materials.bronze : materials.green)
      for (let leaf = 0; leaf < (feather ? 8 : 4); leaf++) {
        const progress = .34 + leaf / (feather ? 14 : 7)
        const position = start.clone().lerp(tip, progress)
        const side = leaf % 2 ? 1 : -1
        const blade = ellipsoid(group, feather ? materials.petal : leaf % 2 ? materials.green : materials.leaf,
          [position.x + side * .05, position.y, position.z], [feather ? .072 : .08, .022, feather ? .018 : .033])
        blade.rotation.z = side * .48
        blade.rotation.y = angle
      }
    }
  }

  function lamp(group: THREE.Group, giftId: string) {
    const { bronze, dark, glass, glow, red, paper } = materials
    function drum(top: number, base: number, height: number, finish: Material, y: number, sides = 16) {
      return mesh(group, new THREE.CylinderGeometry(top, base, height, sides), finish, 0, y, 0)
    }
    function ribs(radius: number, upper: number, from: number, to: number, count: number) {
      for (let index = 0; index < count; index++) {
        const angle = (index + .5) * Math.PI * 2 / count
        const x = Math.cos(angle), z = Math.sin(angle)
        rod(group, new THREE.Vector3(x * radius, from, z * radius), new THREE.Vector3(x * upper, to, z * upper), .007, dark)
      }
    }
    if (giftId === 'star-lamp') {
      const star = new THREE.Shape()
      for (let i = 0; i < 10; i++) {
        const a = Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? .132 : .27
        if (!i) star.moveTo(0, r)
        else star.lineTo(Math.cos(a) * r, Math.sin(a) * r)
      }
      star.closePath()
      const shell = new THREE.ExtrudeGeometry(star, { depth: .068, bevelSize: .009, bevelThickness: .009, bevelSegments: 1 })
      mesh(group, shell, bronze, 0, .296, -.034)
      mesh(group, shell, glow, 0, .296, -.044).scale.set(.88, .88, 1.3)
      glint(group, 0, .296, .078)
      for (const side of [-1, 1]) for (let i = 0; i < 5; i++) {
        const a = Math.PI / 2 + i * Math.PI * 2 / 5
        rod(group, new THREE.Vector3(0, .296, side * .065),
          new THREE.Vector3(Math.cos(a) * .244, .296 + Math.sin(a) * .244, side * .055), .005, bronze)
      }
      mesh(group, new THREE.TorusGeometry(.029, .006, 6, 14), bronze, 0, .597)
      drum(.005, .005, .13, bronze, .098)
      ellipsoid(group, red, [0,.031,0], [.024,.031,.024])
      return
    }
    if (giftId === 'blessing-river-lantern') {
      drum(.164, .115, .062, dark, .031)
      ring(group, .161, .009, bronze, .061)
      for (let row = 0; row < 2; row++) for (let i = 0; i < 7; i++) {
        const a = (i + row / 2) * Math.PI * 2 / 7, r = row ? .089 : .143
        const petal = ellipsoid(group, row ? materials.petalLight : materials.coral,
          [Math.sin(a) * r, row ? .15 : .114, Math.cos(a) * r], [.072, .129, .031])
        petal.rotation.set(row ? .43 : .98, a, 0, 'YXZ')
      }
      ellipsoid(group, glow, [0,.21,0], [.054,.118,.054])
      mesh(group, new THREE.ConeGeometry(.043,.095,10), glow, 0,.328).rotation.z = -.17
      glint(group, 0, .33, .034)
      return
    }
    if (giftId === 'beacon') {
      drum(.189, .196, .043, dark, .0215)
      for (let i = 0; i < 5; i++) {
        drum(.142 - i * .016, .158 - i * .016, .078, i % 2 ? red : paper, .082 + i * .078)
      }
      box(group, .052,.09,.025, dark, 0,.085,.144)
      drum(.128, .114, .035, dark, .45)
      ring(group, .126, .008, bronze, .485)
      drum(.077, .077, .126, glass, .534)
      drum(.05, .05, .11, glow, .533)
      glint(group, 0, .54, .083)
      ribs(.08, .08, .465, .598, 6)
      drum(.008, .128, .085, dark, .638)
      ellipsoid(group, bronze, [0,.685,0], [.016,.018,.016])
      return
    }
    if (giftId === 'hearth') {
      const { oak, wood, ivory, glaze, flame } = materials
      panel(group,.54,.052,.265,dark,0,.028,0,.009)
      panel(group,.53,.065,.245,oak,0,.423,0,.011)
      box(group,.44,.344,.024,dark,0,.224,-.086)
      // Brick lintel with a real opening extending all the way back to the flue.
      const lintel = new THREE.Shape()
      lintel.moveTo(-.223,.052)
      lintel.lineTo(-.223,.392)
      lintel.lineTo(.223,.392)
      lintel.lineTo(.223,.052)
      lintel.lineTo(.149,.052)
      lintel.lineTo(.149,.197)
      lintel.absarc(0,.197,.149,0,Math.PI,false)
      lintel.lineTo(-.149,.052)
      lintel.closePath()
      mesh(group,new THREE.ExtrudeGeometry(lintel,{depth:.17,bevelEnabled:false}),wood,0,0,-.079)
      mesh(group,new THREE.TorusGeometry(.154,.01,8,32,Math.PI),ivory,0,.197,.093)
      for (const s of [-1,1]) {
        box(group,.019,.147,.014,ivory,s*.154,.125,.094)
        for (let row=0; row<4; row++) {
          const width = row === 3 ? .094 : .061
          box(group,width,.059,.014,oak,s*(.227-width/2),.089+row*.068,.093)
        }
      }
      for (const x of [-.169,-.056,.056,.169]) box(group,.107,.035,.014,oak,x,.371,.093)
      // Curved tips share a root behind two crossed logs. The smaller,
      // hotter centre sits on the fire facing the room.
      const fire = new THREE.Shape()
      fire.moveTo(-.071,0)
      fire.bezierCurveTo(-.121,.048,-.081,.091,-.057,.119)
      fire.quadraticCurveTo(-.055,.074,-.034,.085)
      fire.bezierCurveTo(-.007,.108,.016,.155,.003,.19)
      fire.bezierCurveTo(.072,.157,.067,.092,.055,.062)
      fire.quadraticCurveTo(.09,.086,.087,.119)
      fire.quadraticCurveTo(.129,.045,.062,0)
      fire.closePath()
      const fireShape = new THREE.ExtrudeGeometry(fire,{depth:.029,bevelThickness:.006,bevelSize:.005,bevelSegments:2,curveSegments:8})
      mesh(group,fireShape,flame,0,.094,-.018)
      mesh(group,fireShape,glow,.009,.093,.019).scale.set(.53,.62,.5)
      glint(group, .009, .183, .048)
      rod(group,v(-.119,.076,.042),v(.107,.114,.071),.021,wood)
      rod(group,v(-.109,.117,.073),v(.115,.076,.09),.021,oak)
      mesh(group,new THREE.CylinderGeometry(.04,.034,.073,18),glaze,.123,.492,.009)
      mesh(group,new THREE.CircleGeometry(.032,18),wood,.123,.529,.009).rotation.x=-Math.PI/2
      mesh(group,new THREE.TorusGeometry(.021,.006,7,16),glaze,.164,.495,.009)
      return
    }
    drum(.08, .126, .05, dark, .025)
    drum(.022, .033, .29, dark, .194)
    ring(group, .037, .008, bronze, .065)
    drum(.087, .043, .046, dark, .355)
    drum(.13, .085, .208, glass, .482, 8)
    drum(.071, .061, .194, glow, .482, 8)
    if (giftId === 'path-lamp') glint(group, 0, .486, .12)
    ribs(.085, .134, .379, .586, 8)
    ring(group, .136, .01, bronze, .584)
    drum(.016, .173, .098, dark, .64, 8)
    ellipsoid(group, bronze, [0, .704, 0], [.022,.023,.022])
  }

  function paperCard(group: THREE.Group) {
    box(group, .4, .31, .013, materials.paper, 0, .2, 0)
    box(group, .37, .006, .016, materials.paperEdge, 0, .054, 0)
    for (let line = 0; line < 4; line++) box(group, .19 - line * .025, .006, .002, materials.ink, -.045, .27 - line * .035, .008)
    ellipsoid(group, materials.red, [.124, .104, .018], [.027, .027, .009])
    const seal = mesh(group, new THREE.TorusGeometry(.016, .002, 4, 14), materials.bronze, .124, .104, .027)
    seal.rotation.z = .2
    group.rotation.x = -.12
  }

  function filmRoll(group: THREE.Group) {
    const {vinyl,amber,coral,bronze,paper,blue,indigo}=materials
    const x=-.122
    mesh(group,new THREE.CylinderGeometry(.145,.145,.443,32),vinyl,x,.239)
    mesh(group,new THREE.CylinderGeometry(.148,.148,.315,32),amber,x,.237)
    mesh(group,new THREE.CylinderGeometry(.15,.15,.041,32),coral,x,.123)
    for(const h of [.03,.451]){
      mesh(group,new THREE.CylinderGeometry(.158,.158,.048,32),vinyl,x,h)
      ring(group,.155,.004,bronze,h).position.x=x
    }
    mesh(group,new THREE.CylinderGeometry(.068,.068,.051,24),materials.dark,x,.49)
    ring(group,.062,.008,paper,.515).position.x=x
    medallion(group,.069,.012,paper,x,.263,.15)
    inlay(group,.051,4,bronze,x,.263,.159)
    // A short curving strip of film, no photographs or personal metadata.
    const path=(u:number)=>v(x+.116+.36*u,.206,.073+.07*Math.sin(u*4.35))
    for(let i=0;i<4;i++) {
      const a=path(i/4), b=path((i+1)/4)
      const strip=new THREE.Group()
      strip.position.copy(a).lerp(b,.5)
      strip.rotation.y=Math.atan2(a.z-b.z,b.x-a.x)
      group.add(strip)
      const w=a.distanceTo(b)
      box(strip,w+.004,.234,.013,vinyl)
      box(strip,w-.01,.145,.016,i%2 ? indigo : blue)
      if (i === 2) glint(strip, 0, 0, .015)
      for(const side of [-1,1])for(const px of [-w*.25,w*.25]) {
        box(strip,.019,.012,.015,paper,px,side*.091)
      }
    }
  }

  function nameplate(group: THREE.Group) {
    const {oak,bronze,ivory,paper,dark}=materials
    for(const side of [-1,1]) {
      rod(group,v(side*.23,.285,0),v(0,.458,0),.01,bronze)
    }
    medallion(group,.033,.026,bronze,0,.46,0)
    panel(group,.65,.35,.065,oak,0,.18,0,.054)
    panel(group,.6,.308,.016,bronze,0,.19,.044,.04)
    panel(group,.57,.282,.012,dark,0,.19,.062,.034)
    for(const side of [-1,1]) {
      medallion(group,.014,.01,bronze,.242*side,.28,.076)
      rod(group,v(-.125+side*.096,.184,.078),v(-.125,.27,.078),.013,ivory)
      box(group,.016,.079,.014,ivory,-.125+side*.07,.153,.078)
    }
    box(group,.156,.014,.02,ivory,-.125,.11,.078)
    box(group,.034,.064,.02,bronze,-.125,.14,.078)
    glint(group, -.125, .163, .093)
    box(group,.19,.018,.014,paper,.123,.207,.076)
    box(group,.116,.013,.014,paper,.086,.164,.076)
  }

  function records(group: THREE.Group) {
    const {oak,wood,bronze,berry,vinyl,amber,dark,indigo}=materials
    for (const side of [-1,1]) {
      box(group,.032,.256,.28,wood,side*.272,.128)
      for(let row=0;row<3;row++)box(group,.532,.073,.028,oak,0,.04+.084*row,.127*side)
    }
    box(group,.55,.024,.255,wood,0,.012)
    panel(group,.159,.062,.01,bronze,0,.15,.149,.01)
    box(group,.11,.017,.008,wood,0,.15,.159)
    const sleeve=panel(group,.374,.383,.039,berry,-.063,.274,-.057,.011)
    sleeve.rotation.z=.129
    panel(group,.373,.394,.024,indigo,.019,.249,-.097,.01)
    const disc=new THREE.Group()
    group.add(disc)
    disc.position.set(.035,.355,.041)
    disc.rotation.x=-.109
    medallion(disc,.214,.025,vinyl,0,0,0)
    glint(disc, .118, .107, .021)
    for(const sign of [-1,1]) {
      for (let i=0;i<5;i++)mesh(disc,new THREE.TorusGeometry(.105+i*.023,.0026,5,44),dark,0,0,sign*.013)
      medallion(disc,.084,.004,amber,0,0,sign*.015)
      medallion(disc,.014,.004,vinyl,0,0,sign*.019)
    }
  }

  function frame(group: THREE.Group, giftId: string) {
    if (giftId === 'nameplate') { nameplate(group); return }
    if (giftId === 'film-roll') { filmRoll(group); return }
    const width = .52, height = .45
    box(group, width, height, .045, materials.dark, 0, height / 2 + .055, 0)
    box(group, width - .055, height - .055, .01, materials.paper, 0, height / 2 + .055, .028)
    for (const side of [-1, 1]) {
      box(group, .027, height, .065, materials.wood, side * width / 2, height / 2 + .055, .008)
      box(group, width, .027, .065, materials.wood, 0, height / 2 + .055 + side * height / 2, .008)
    }
    for (let line = 0; line < 3; line++) box(group, .24 - line * .035, .007, .003, materials.ink, -.025, height / 2 + .09 - line * .031, .035)
    box(group, .25, .025, .22, materials.wood, 0, .013, -.025)
    const support = box(group, .055, height * .75, .025, materials.wood, 0, height * .35, -.075)
    support.rotation.x = -.25
    group.rotation.y = -.12
  }

  function furniture(group: THREE.Group, giftId: string) {
    if (giftId === 'station-clock') {
      mesh(group, new THREE.CylinderGeometry(.045, .07, .39, 12), materials.dark, 0, .215, -.009)
      box(group, .25, .04, .19, materials.dark, 0, .02, 0)
      const dial = mesh(group, new THREE.CylinderGeometry(.19, .19, .045, 28), materials.bronze, 0, .59, 0)
      dial.rotation.x = Math.PI / 2
      const face = mesh(group, new THREE.CircleGeometry(.167, 28), materials.paper, 0, .59, .024)
      face.rotation.z = 0
      rod(group,v(0,.59,.034),v(-.073,.649,.034),.01,materials.dark)
      rod(group,v(0,.59,.036),v(.096,.679,.036),.008,materials.dark)
      rod(group,v(0,.59,.041),v(.046,.47,.041),.004,materials.red)
      medallion(group,.017,.014,materials.red,0,.59,.048)
      glint(group, 0, .59, .063)
      mesh(group,new THREE.TorusGeometry(.181,.012,8,40),materials.dark,0,.59,.018)
      ring(group,.066,.008,materials.bronze,.123).position.z=-.009
      ring(group,.048,.006,materials.bronze,.375).position.z=-.009
      for (let mark = 0; mark < 12; mark++) {
        const angle = mark / 12 * Math.PI * 2
        const tick = box(group, .007, .018, .003, materials.ink, Math.sin(angle) * .143, .59 + Math.cos(angle) * .143, .027)
        tick.rotation.z = -angle
      }
      return
    }
    if (giftId === 'umbrella') { umbrella(group); return }
    if (giftId === 'scratch-tree') {
      box(group, .44, .04, .37, materials.cotton, 0, .02, 0)
      mesh(group, new THREE.CylinderGeometry(.055, .055, .47, 14), materials.wood, -.08, .275, 0)
      for (let wrap = 0; wrap < 13; wrap++) ring(group, .056, .004, materials.seam, .08 + wrap * .029).position.x = -.08
      box(group, .32, .045, .29, materials.cotton, -.08, .53, 0)
      return
    }
    if (giftId === 'record-rack') { records(group); return }
    if (giftId === 'bookshelf') {
      const spines=[materials.berry,materials.amber,materials.teal,materials.ivory,materials.indigo,materials.coral]
      for (const side of [-1, 1]) box(group, .035, .607, .23, materials.wood, side * .25, .3035, 0)
      for (const y of [.058, .319, .58]) box(group, .52, .03, .23, materials.oak, 0, y, 0)
      box(group,.58,.036,.26,materials.oak,0,.61)
      box(group,.5,.512,.011,materials.dark,0,.315,-.114)
      for(let row=0;row<2;row++)for(let i=0;i<6;i++){
        const volume=new THREE.Group(), h=.153+((i+row*2)%4)*.018
        volume.position.set(-.194+i*.066+Number(i===5)*.033,.074+row*.26,.023)
        group.add(volume)
        if(i===5)volume.rotation.z=.14
        box(volume,.059,h,.155,spines[row ? 5-i : i],0,h/2)
        if (row === 1 && i === 2) glint(volume, 0, h-.027, .088)
        for(const y of [.031,h-.027])box(volume,.041,.007,.004,materials.bronze,0,y,.079)
      }
      return
    }
    for (const x of [-.23, .23]) {
      for (const z of [-.12, .12]) box(group, .035, .27, .035, materials.dark, x, .135, z)
      box(group, .035, .28, .035, materials.dark, x, .37, -.13)
    }
    for (let slat = 0; slat < 4; slat++) box(group, .59, .028, .055, materials.oak, 0, .28, -.1 + slat * .068)
    for (const y of [.41, .49]) box(group, .59, .055, .025, materials.oak, 0, y, -.13)
    if (giftId === 'bench') glint(group, -.135, .302, .105)
  }

  function keepsake(group: THREE.Group, giftId: string) {
    const { blue, coral, paper, sea, red, pollen, leaf } = materials
    function fold(material: Material, ...points: number[]) {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
      geometry.computeVertexNormals()
      mesh(group, geometry, material)
    }
    if (giftId === 'spark-wish-slip') { wish(group); return }
    if (giftId === 'postmark') { postmark(group); return }
    if (giftId === 'folded-bag') { satchel(group); return }
    if (giftId === 'family-letter') {
      // Half-open envelope. The insert and its seal sit behind the front folds.
      box(group, .44, .264, .024, blue, 0, .132, -.014)
      fold(blue, -.22,.264,-.015, 0,.46,-.066, .22,.264,-.015)
      box(group, .367, .237, .009, paper, 0, .211, .006).rotation.z = .103
      ellipsoid(group, coral, [0,.236,.019], [.037,.036,.012])
      glint(group, 0, .236, .041)
      ellipsoid(group, leaf, [.024,.276,.018], [.025,.012,.005]).rotation.z = .41
      for (const sign of [-1, 1]) {
        fold(blue, .22*sign,.264,.017, .22*sign,0,.022, 0,.137,.033)
        for (let i = 0; i < 6; i++) box(group, .023, .03, .003, i % 2 ? red : sea, sign*.203, .022+i*.043,.027).rotation.z = -.46
      }
      fold(blue, -.22,0,.022, 0,.165,.056, .22,0,.022)
      group.rotation.x = -.16
      return
    }
    if (giftId === 'postcard') {
      box(group, .48,.32,.022,paper,0,.16)
      box(group, .45,.172,.005,coral,0,.22,.014)
      ellipsoid(group,pollen,[.12,.15,.019],[.033,.033,.003])
      box(group,.45,.124,.009,sea,0,.076,.021)
      for (let i = 0; i < 5; i++) box(group,.12,.009,.003,i%2 ? blue : materials.seam, i*.078-.158, .035+(i%3)*.03,.027).rotation.z = .14
      box(group,.064,.068,.006,paper,.172,.258,.021)
      box(group,.055,.058,.006,pollen,.172,.258,.025)
      glint(group, .172, .258, .033)
      fold(paper, -.173,.147,.033, -.075,.154,.057, -.075,.217,.029)
      fold(materials.paperEdge, -.075,.217,.029, -.075,.154,.057, .039,.164,.025)
      fold(paper, -.186,.154,.04, -.073,.085,.045, .053,.16,.04)
      group.rotation.x = -.16
      return
    }
    if (giftId !== 'paper-crane') { paperCard(group); return }
    // A valley fold along the spine, mountain folds on each wing. Keep the
    // neck and tail broad enough to read when the parcel is seen edge-on.
    const vermilion = new THREE.MeshStandardMaterial({ color: 0xbf351b, roughness: .86, side: THREE.DoubleSide })
    for (const side of [1, -1]) {
      const ridge = [-.032,.152,.047*side]
      const tip = [-.142,.336,.285*side]
      const breast = [-.13,.103,0], tail = [.139,.092,0]
      fold(coral, ...breast, ...ridge, 0,0,.008*side)
      fold(vermilion, ...ridge, ...tail, 0,0,.008*side)
      fold(coral, ...ridge, ...tail, 0,.223,0)
      fold(vermilion, ...breast, ...ridge, 0,.223,0)
      fold(coral, ...breast, ...tip, ...ridge)
      fold(vermilion, ...tip, ...tail, ...ridge)
      fold(coral, ...breast, -.225,.265,.008*side, -.149,.185,.022*side)
      fold(vermilion, ...breast, -.149,.185,.022*side, ...ridge)
      fold(coral, ...tail, .324,.268,0, .102,.157,.024*side)
      fold(vermilion, ...tail, .102,.157,.024*side, ...ridge)
    }
    fold(vermilion, -.225,.265,.008, -.3,.206,0, -.194,.232,-.008)
    glint(group, -.032, .164, .061)
    group.rotation.y = .28
  }

  function parcel(group: THREE.Group, fuel: boolean) {
    if (fuel) {
      mesh(group, new THREE.CylinderGeometry(.12, .12, .41, 18), materials.dark, 0, .24, 0)
      mesh(group, new THREE.CylinderGeometry(.122, .122, .23, 18), materials.cell, 0, .24, 0)
      for (const y of [.055, .425]) mesh(group, new THREE.CylinderGeometry(.14, .14, .045, 18), materials.bronze, 0, y, 0)
      for (const x of [-.045, .045]) box(group, .027, .055, .025, materials.dark, x, .48, 0)
      return
    }
    box(group, .43, .3, .32, materials.paperEdge, 0, .15, 0)
    box(group, .45, .035, .34, materials.wood, 0, .315, 0)
    box(group, .047, .302, .325, materials.cotton, -.08, .151, 0)
    box(group, .432, .302, .041, materials.cotton, 0, .151, .06)
    box(group, .11, .07, .003, materials.paper, .08, .21, .162)
  }

  function scene(group: THREE.Group) {
    mesh(group, new THREE.CylinderGeometry(.27, .29, .065, 24), materials.dark, 0, .033, 0)
    mesh(group, new THREE.CylinderGeometry(.25, .25, .025, 24), materials.soil, 0, .077, 0)
    const garden = new THREE.Group()
    garden.scale.setScalar(.55); garden.position.y = .08
    plant(garden)
    group.add(garden)
    mesh(group, new THREE.SphereGeometry(.27, 20, 14, 0, Math.PI * 2, 0, Math.PI / 2), materials.glass, 0, .085, 0)
    ring(group, .27, .008, materials.bronze, .085)
    ellipsoid(group, materials.glow, [.1, .27, .025], [.025, .025, .025])
  }

  function sculpture(gift: GiftDefinition) {
    const group = new THREE.Group()
    group.name = 'gift:' + gift.id
    switch (gift.render) {
      case 'ball': ball(group); break
      case 'cloth': cloth(group, gift.id); break
      case 'flower': flowers(group); break
      case 'plant': plant(group, gift.id === 'feather'); break
      case 'lamp': lamp(group, gift.id); break
      case 'frame': frame(group, gift.id); break
      case 'furniture': furniture(group, gift.id); break
      case 'keepsake': keepsake(group, gift.id); break
      case 'scene': scene(group); break
      case 'package': parcel(group, gift.effect === 'fuel'); break
    }
    // Rotated cloth, tags and umbrellas need their true lowest vertex.
    // A rotated axis-aligned bounding box leaves them hovering over the shadow.
    const bounds = new THREE.Box3().setFromObject(group, true)
    const size = bounds.getSize(new THREE.Vector3())
    const scale = Math.min(.61 / size.x, .8 / size.y, .5 / size.z)
    group.scale.setScalar(scale)
    group.position.set(-(bounds.min.x + bounds.max.x) * scale / 2, -bounds.min.y * scale, -(bounds.min.z + bounds.max.z) * scale / 2)
    group.userData = { giftId: gift.id, render: gift.render, templateVersion: gift.version }
    return group
  }

  const quantities = new Map<string, number>()
  for (const item of items) {
    if (!getGift(item.giftId) || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) continue
    quantities.set(item.giftId, Math.min(Number.MAX_SAFE_INTEGER, (quantities.get(item.giftId) ?? 0) + item.quantity))
  }
  const manifest = [...quantities].map(([giftId, quantity]) => ({ giftId, quantity, displayed: Math.min(quantity, 3), render: getGift(giftId)!.render }))
  const count = manifest.reduce((sum, entry) => sum + entry.displayed, 0)
  const columns = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(count))))
  let index = 0
  for (const entry of manifest) for (let copy = 0; copy < entry.displayed; copy++) {
    const object = sculpture(getGift(entry.giftId)!)
    const slot = new THREE.Group()
    slot.name = entry.giftId + ':' + (copy + 1)
    slot.add(object)
    slot.position.set((index % columns - (Math.min(columns, count) - 1) / 2) * .66, 0, Math.floor(index / columns) * .57)
    root.add(slot)
    index++
  }
  if (count) {
    const bounds = new THREE.Box3().setFromObject(root, true)
    const size = bounds.getSize(new THREE.Vector3())
    const scale = Math.min(1.6 / size.x, 1 / size.y, 1.3 / size.z)
    const center = bounds.getCenter(new THREE.Vector3())
    for (const child of root.children) {
      child.position.sub(new THREE.Vector3(center.x, bounds.min.y, center.z)).multiplyScalar(scale)
      child.scale.multiplyScalar(scale)
    }
  }
  root.userData = {
    manifest,
    representation: 'lit-procedural-template-geometry',
    maxCopiesPerGift: 3,
    displayedCopies: count,
    bounds: { maxWidth: 1.6, maxHeight: 1, maxDepth: 1.3, floor: 0 },
  }
  return root
}
