import type {EncounterActivity, EncounterEvent, EncounterOpening, EncounterOutcome, EncounterPursuit, EncounterSocial} from '../serviceStoryControls'

type Passage = { scene: string; first: string; second: string }
type Scene = { zh: Passage; en: Passage }

const passages: Record<EncounterActivity, [Scene, Scene]> = {
  postcards: [
    {
      zh: { scene: '一阵风把长椅上的明信片吹得满地都是。', first: '我用手按住最后一张，给那位旅人腾出手去捡椅子底下的几张。', second: '我趴在椅边，把卡在横档上的两张勾了出来。有人一直替我按着那一叠。' },
      en: { scene: 'A gust scattered a stack of postcards from a bench.', first: 'I held down the last card so the other traveler could reach the ones under the bench.', second: 'I reached around the wooden slat and pulled two cards free. Someone kept the stack from taking off again.' },
    },
    {
      zh: { scene: '几张明信片一路滑到台阶边，两位旅人一起捡了回来。', first: '我站在低一级的台阶上接，一张画着树的明信片刚好停在我鞋尖前。', second: '我蹲在上面，一张张捡起递下去。画着树的那张跑得最快，幸好有人在下面接。' },
      en: { scene: 'A few postcards skidded to the edge of the steps. Two travelers gathered them up.', first: 'I stood one step down to catch the cards. The one with a tree on it stopped at my shoe.', second: 'I crouched at the top and passed the cards down. The one with the tree got away from me, but someone below caught it.' },
    },
  ],
  lantern: [
    {
      zh: { scene: '纸灯歪在路旁，灯光只照亮了一小块石头。', first: '我扶稳灯架，等那位旅人展开折进去的纸角。地上的光一下就宽了。', second: '有人替我托着灯架。我把凹进去的那一角慢慢抚平，直到纸面透出均匀的光。' },
      en: { scene: 'A paper lantern leaned sideways, lighting a small patch of stone.', first: 'I steadied the frame while the other traveler unfolded the bent shade. The patch of light spread.', second: 'With someone holding the frame, I could ease the folded corner out until the whole shade glowed evenly.' },
    },
    {
      zh: { scene: '拐角那盏纸灯被风吹斜了，两位旅人停下来扶它。', first: '我拢着纸罩挡风，等底座在石缝旁放平了，才慢慢松手。', second: '那位旅人护着纸罩，我把底座移开半寸。试着松开时，这回它站稳了。' },
      en: { scene: 'Wind tilted the paper lantern at a bend in the path. Two travelers stopped to right it.', first: 'I cupped the shade against the wind and waited for the base to sit flat before letting go.', second: 'The other traveler shielded the shade while I nudged the base clear of a crack. This time it stood on its own.' },
    },
  ],
  leaves: [
    {
      zh: { scene: '长椅旁散着落叶，两位旅人在地上拼出一条小鱼。', first: '我用一片细长的叶子摆鱼尾。放歪了一点，那条鱼倒像正要转弯。', second: '我挑了两片宽叶摆鱼身。等旁边的人把细尾巴放好，我才看清它朝哪边游。' },
      en: { scene: 'Two travelers arranged fallen leaves into a little fish beside a bench.', first: 'I chose a narrow leaf for the tail. I set it a little crooked, which made the fish look as if it were turning.', second: 'I laid down two broad leaves for its body. When the other traveler added the tail, I could tell which way it was swimming.' },
    },
    {
      zh: { scene: '两位旅人拾了几片落叶，在石面上摆出一只鸟。', first: '我把两片弯叶展成翅膀，特意在中间空了一点，等那片小叶子做鸟头。', second: '我顺着两片叶翅留下的空当，放进一片小叶做头。叶柄刚好朝前，像尖尖的喙。' },
      en: { scene: 'Two travelers gathered fallen leaves and laid out a bird on a flat stone.', first: 'I spread two curved leaves for wings and left a little room for the leaf that would be the head.', second: 'I fitted a little leaf between the wings the other traveler had made. With its stem pointing forward, it even had a beak.' },
    },
  ],
}

const recognition = {
  zh: {
    postcards: '我认出了上回和我一起捡明信片的那位旅人。',
    lantern: '是上回一起扶过纸灯的那位旅人，我一眼就认出来了。',
    leaves: '看到那位旅人，我想起了上回我们用落叶摆的图案。',
  },
  en: {
    postcards: 'I recognized the traveler who helped me gather the postcards last time. ',
    lantern: 'I knew that traveler from the time we straightened the paper lantern together. ',
    leaves: 'Seeing that traveler again brought back the pattern we made with fallen leaves. ',
  },
}

type Bilingual = readonly [zh: string, en: string]
type SharedOpening = { scene:Bilingual; first:Bilingual; second:Bilingual; results:Partial<Record<EncounterOutcome,Bilingual>> }

const locations:Record<EncounterEvent['world'],Record<EncounterActivity,Bilingual>> = {
  courtyard:{
    postcards:['庭院的回廊尽头，','At the far end of the courtyard arcade, '],
    lantern:['庭院的灯廊里，','In the courtyard lantern gallery, '],
    leaves:['庭院树荫下，','In the shade of the courtyard trees, '],
  },
  tide:{
    postcards:['回廊临水的转角，','At the waterside bend in the arcade, '],
    lantern:['潮汐回廊的石拱下，','Under a stone arch in Tidal Arcade, '],
    leaves:['回廊的临水小径上，','Along the waterside path in the arcade, '],
  },
  isles:{
    postcards:['星屿的云桥旁，','Beside a cloud bridge in the isles, '],
    lantern:['星屿桥头的亭子里，','In a pavilion at the end of an island bridge, '],
    leaves:['星屿面朝云海的一侧，','On the side of the island facing the clouds, '],
  },
}

const recordedOpenings:Record<EncounterOpening,SharedOpening> = {
  gust:{
    scene:['一阵横风掀翻了摊开的明信片。','a crosswind swept the postcards off a table.'],
    first:['我用胳膊挡住风口，把落下来的卡片一张张递过去。','I leaned into the wind and passed over each card as it landed.'],
    second:['我蹲低了接卡片，刚伸出手，一张又从指尖溜了过去。','I crouched to catch the cards. One slipped past my fingertips just as I reached for it.'],
    results:{
      completed:['两位旅人守着风口，直到最后一张也回到了桌上。','The travelers held their places until the last card was back on the table.'],
      adapted:['风里叠不稳，他们把接到的卡片分成两小摞，挪到背风处。','One stack kept toppling, so they moved two smaller piles into the lee.'],
      deferred:['两人先拢住眼前这几张，压稳卡片才停手，还没来得及理齐。','They weighed down the cards within reach and left them safe, still unsorted.'],
      abandoned:['又一阵风起来，两人把卡片收拢压住，放弃了在风口排图案的打算。','Another gust put an end to their idea of arranging a display. They gathered the cards and weighed them down.'],
    },
  },
  wet_ink:{
    scene:['桌面返了潮，两张明信片的墨迹还没干，一揭就会蹭花。','damp had risen through the tabletop. Lifting two postcards would smear the ink.'],
    first:['我停在没上色的白边，小心试了试纸有没有粘住。','I tried an unprinted margin to see whether the paper had stuck.'],
    second:['我从旁边看反光，哪一处墨色还亮着，就指给另一位旅人看。','From the side I could see the shine of the wet ink and point it out to the other traveler.'],
    results:{
      completed:['等墨面都失了光，两人从白边揭起卡片，图案保住了。','When the ink lost its shine, they lifted the cards by their margins. The pictures came away clean.'],
      adapted:['他们把叠放改成了平铺，两幅图隔着一点空隙，各自晾着。','They gave up on stacking and laid the pictures apart to dry.'],
      deferred:['墨迹还湿，两人只把周围腾空，留下这两张平平地晾着。','The ink was still wet. They cleared the space around the two cards and left them flat.'],
    },
  },
  sorting_table:{
    scene:['长案上的明信片混成一摞，两位旅人试着按图案理顺。','two travelers tried to put a mixed stack of illustrated postcards in order.'],
    first:['我翻开最上面的几张，把有相同笔触的挪到一起。','I turned over the top few cards and put matching brushstrokes side by side.'],
    second:['我从另一头看，把接得上的图案转过来，拼给对方看。','From the other end of the table I turned the cards until neighboring pictures lined up.'],
    results:{
      completed:['最后一张翻过来，整排图案正好接上了。','They turned the last card and the pictures lined up in a single row.'],
      adapted:['两幅图怎么也接不上，他们索性分成两排，让每排各有个开头。','Two pictures refused to meet, so they made two shorter rows, each with its own beginning.'],
      deferred:['一组图案还对不上，两人把它单独留在桌角，没混回理好的那一排。','One group still did not match. They left it safely apart from the finished row.'],
    },
  },
  tilted_frame:{
    scene:['一盏纸灯歪向一边，影子斜斜地落在脚边。','a paper lantern leaned sideways, casting its shadow across the path.'],
    first:['我托着灯架，试出往哪边稍稍用力，架子就不再晃。','I steadied the frame and felt for the direction that stopped it rocking.'],
    second:['我沿着底座摸了一圈，才找到顶住它的那条石缝。','I ran my fingers around the base until I found the joint in the stone that tipped it.'],
    results:{
      completed:['他们把底座移过石缝，灯终于稳稳地立住。','They eased the base clear of a joint in the stone, and the lantern stood upright.'],
      adapted:['原来的落脚处太斜，两人把纸灯挪到旁边一块平石上。','The old spot sloped too steeply, so they settled the lantern on a flatter stone nearby.'],
      deferred:['架子还晃，两人把灯放低靠稳，这回先不立起来。','The frame still wobbled. They rested the lantern low against a support and left it there for now.'],
    },
  },
  torn_shade:{
    scene:['纸灯的罩子裂了一口，光从裂缝里漏出来。','a split in a paper shade let out a narrow blade of light.'],
    first:['我托起灯罩，让裂口两边松下来，没有再绷着纸。','I lifted the shade just enough to take the strain off the split.'],
    second:['我用指腹轻轻对齐破边，稍一使劲，纸便簌簌作响。','I eased the torn edges together with my fingertips. The paper crackled at the slightest pressure.'],
    results:{
      completed:['两人把破边夹进原有的压条，纸罩合上了。','They fitted the edges under the existing strip, closing the gap.'],
      adapted:['把破边硬合起来会撕得更长，他们换了个角度，将裂口挡在灯架后面。','Forcing the edges together would tear them further. They turned the split behind the frame instead.'],
      deferred:['纸边还会滑开，两人先把罩子放平护好，裂口留着。','The edges kept slipping. They laid the shade flat and protected the split for now.'],
      abandoned:['脆纸承不住第二下，两人决定停止修补，把灯罩平放在架旁。','The brittle paper would not take another pull. They stopped the repair and laid the shade beside its frame.'],
    },
  },
  workbench:{
    scene:['工作台上躺着一盏纸灯，两个人试着把灯罩装回架子。','a paper lantern lay on a workbench. The two travelers tried to fit its shade to the frame.'],
    first:['我稳住下端的小圈，转到能对上接口的位置。','I steadied the lower hoop and turned it until the joint lined up.'],
    second:['我从上面看灯罩边缘，把翘出来的纸角往回收。','From above I could see which corners stuck out and ease them inward.'],
    results:{
      completed:['两个接头都对上了，灯罩顺顺当当地落到架子上。','Both joints lined up and the shade settled onto its frame.'],
      adapted:['灯罩只套得进一半，两人换了个方向装，给翘角留下空隙。','The shade stopped halfway. They fitted it the other way around, leaving room for the uneven corner.'],
      deferred:['最后一个接口还差一点，两人把灯架平稳搁在台上，放下了手。','The last joint would not meet. They left the frame stable on the bench.'],
    },
  },
  scattered_pattern:{
    scene:['风打散了地上的叶片图案，只剩几片还挨在一起。','a gust scattered a pattern of leaves. Only a handful still touched.'],
    first:['我按住还在原处的几片叶，试着记清它们的朝向。','I held the remaining leaves in place and traced their directions with my eyes.'],
    second:['我从外圈捡回散叶，沿着那几片没动的叶尖试摆。','I gathered leaves from the outside and tried them against the tips that had stayed put.'],
    results:{
      completed:['两人顺着留下的轮廓，把散开的那一圈补齐了。','Following the outline that remained, they filled in the missing ring.'],
      adapted:['旧轮廓记不全了，他们把散叶摆成了两道相交的弧。','They could not recover the old outline, so they made two crossing arcs instead.'],
      deferred:['风还没停，两人把剩下的叶片拢在背风处，没急着重新拼。','The wind kept up. They gathered the loose leaves in the lee and put the pattern aside for now.'],
    },
  },
  brittle_leaves:{
    scene:['几片落叶一折就碎，两位旅人试着用它们拼出一条花边。','the fallen leaves cracked when bent. Two travelers tried to lay them into a border.'],
    first:['我托着叶背慢慢放，干叶落下来的声音比我想的还轻。','I supported each leaf from underneath. It made a softer sound than I expected when I put it down.'],
    second:['我沿外侧摆碎片，让尖的一头朝里，尽量不再碰叶脉。','I set fragments around the outside, points inward, trying not to touch the brittle veins again.'],
    results:{
      completed:['大叶做底，小碎片补空，两个人把花边接成了一圈。','Whole leaves formed a base and fragments filled the gaps. Together they closed the border.'],
      adapted:['碎叶接不起原先的花边，他们只取小片，摆成一串点。','The fragments would not hold a border, so they used the small pieces to make a dotted line.'],
      deferred:['边上还有个缺口，两人把余下的叶片轻轻拢在一旁，先不动它。','A gap remained. They gathered the loose pieces beside it and left the border unfinished.'],
      abandoned:['碎叶轻轻一碰便散，两人索性停手，让它们留在原处。','The slightest touch broke the pieces apart. They called it off and left the leaves where they lay.'],
    },
  },
  sheltered_step:{
    scene:['背风的台阶上有一小撮落叶，两位旅人想用它们排个图案。','a handful of leaves lay on a sheltered step. Two travelers set about making a pattern.'],
    first:['我沿着石阶边缘摆出第一道线，好给另一边留点地方。','I laid out the first line along the lip of the step, leaving room on the other side.'],
    second:['我在空处试放几片浅色叶子，退开一点再看间距。','I tried a few pale leaves in the open space and stepped back to judge the gaps.'],
    results:{
      completed:['两道叶线在中间碰头，台阶上多了一幅完整的小图。','The two lines met in the middle, completing the little pattern.'],
      adapted:['台阶上放不下原先的长线，他们顺势绕了一个小弯。','Their first design was too long for the step, so they gave it a bend.'],
      deferred:['一侧的弧线还空着，他们把备用的落叶留在旁边，先停下来。','One side of the curve was still empty. They set the spare leaves beside it and stopped for now.'],
    },
  },
}

const priorMeeting:Record<EncounterActivity,Bilingual>={
  postcards:['我认出了上回一起理过明信片的旅人。','I recognized the traveler from the postcards last time. '],
  lantern:['上回一起看过纸灯，我记得这位旅人。','I remembered this traveler from the paper lantern last time. '],
  leaves:['我想起上回和这位旅人一起摆弄过的那些落叶。','I remembered handling fallen leaves with this traveler last time. '],
}
const resumedMeeting:Record<EncounterActivity,Bilingual>={
  postcards:['是上回没理完的那叠明信片，我们这才接着动手。','These were the postcards we had left unfinished. We picked up where we had stopped. '],
  lantern:['上回这盏灯还没弄好，我们认出彼此，又一起试了一回。','We recognized each other and had another go at the lantern we had left unfinished. '],
  leaves:['上回没摆完的叶子还在，我们又蹲下来试了一回。','We crouched down together again to try the leaf work we had left unfinished. '],
}

const closingNotes:Record<EncounterActivity,Record<EncounterOutcome,{first:Bilingual;second:Bilingual}>>={
  postcards:{
    completed:{first:['等对方点了点最后一张，我才把手收回来。','I took my hand away only after the other traveler tapped the last card.'],second:['我从头又数了一遍，这回可以把手放开了。','I counted the cards once more. This time I could let go.']},
    adapted:{first:['我给它们分开留了地方，画面一下清楚了。','I left a little room between the cards and could see the pictures more clearly.'],second:['我把手往旁边挪了挪，给换过的排法让出地方。','I moved my hand aside to make room for the new arrangement.']},
    deferred:{first:['我绕开那块没理完的地方，让卡片安稳地留着。','I moved around the unfinished part and left the cards undisturbed.'],second:['我最后只清了清旁边的空位，没再碰那几张。','I cleared the space beside the cards without touching them again.']},
    abandoned:{first:['我最后挡了一下风，等卡片压稳就把手松开了。','I blocked the wind one last time and let go once the cards were secure.'],second:['我按住那几张卡片，看着原先留给图案的空位空下来。','I held the cards down and looked at the space where the display would have gone.']},
  },
  lantern:{
    completed:{first:['我慢慢撤开手，灯稳稳地留在原处。','I slowly took my hand away. The lantern stayed steady.'],second:['我走开半步再回头看，灯罩已经端端正正了。','I stepped back for a look. The shade was sitting straight.']},
    adapted:{first:['我换到另一侧托住它，给新的放法让出位置。','I held it from the other side to make room for the new position.'],second:['我从侧面再看了一眼，这个角度倒合适。','I took another look from the side. This angle worked.']},
    deferred:{first:['我先试了试它会不会滑，这才撤开手。','I checked it would not slide before I took my hand away.'],second:['我把胳膊从旁边收回来，没再去碰那个还没妥帖的地方。','I drew my arm back and left the troublesome spot alone.']},
    abandoned:{first:['我松掉原先绷着的那点力，纸就没再裂。','I eased off the tension. The paper stopped tearing.'],second:['手底下又响了一声，我就没再试第二回。','The paper gave another crackle under my hand. I did not try again.']},
  },
  leaves:{
    completed:{first:['我让开第一排叶子，才看到了整个轮廓。','I stepped clear of the first row and finally saw the whole outline.'],second:['我转到另一位旅人站的那一边，从那里也能把图案看全。','I moved to the other traveler’s side. From there I could see the entire pattern too.']},
    adapted:{first:['我顺着新形状把手挪开，没再去接原来的线。','I moved my hand along the new shape and left its old line unfinished.'],second:['我换了个方向放最后一片，让它跟上新的轮廓。','I turned the last leaf to follow the new outline.']},
    deferred:{first:['我把手边的叶片轻轻放好，没堵住那处空隙。','I put down the leaves at my hand and left the gap open.'],second:['我留出了要接下去的位置，就停在这里了。','I left room to continue the pattern and stopped there.']},
    abandoned:{first:['我把掌心那点碎叶轻轻放回原处。','I gently put the fragments from my palm back where they had been.'],second:['我摊开指尖，没有再试着把碎边接起来。','I opened my fingers and stopped trying to join the broken edges.']},
  },
}

// These are actions that actually took place after the shared scene. The
// invitation is allowed to go badly. Only the optional lead-in refers back.
type OutingPassage={scene:Bilingual;host:Bilingual;guest:Bilingual;hostEnding:Bilingual;guestEnding:Bilingual}
const outings:Record<EncounterPursuit,Record<EncounterSocial['exchange'],OutingPassage>>={
 market:{
   joined:{
     scene:['临走时有人提议去赶集，两人在尝梨的摊子前停住了。','On their way out, one suggested the market. They stopped at a stall offering pear slices.'],
     host:['我招呼人去尝梨，摊主先递给我一块带皮的。','I waved the other traveler over to try a pear. The stallholder handed me a piece with the peel on.'],
     guest:['我接了另一块，酸得眼睛都眯起来了。','I tried the other slice. It was tart enough to make me squint.'],
     hostEnding:['本来想夸它甜，咬了一口，我俩都笑了。','I was all set to call it sweet. One bite and we both laughed.'],
     guestEnding:['我把最酸的那头指给对方看，摊主也跟着乐。','I pointed out the really sour end. Even the stallholder laughed.']},
   declined:{
     scene:['一人想去听集市的叫卖，另一人嫌摊子挤，在路口告了别。','One wanted to hear the market cries. The other found the stalls too crowded, and they parted at the corner.'],
     host:['我指了指那边的摊子，才发现对方一直望着没人的小路。','I pointed at the stalls and realized the other traveler was looking down the empty lane.'],
     guest:['我听见人群就不大想挤，直接说了想独自走走。','I could hear the crowd. I said I felt like taking a walk on my own.'],
     hostEnding:['我有点扫兴，还是自己进去逛了。','I was a little disappointed. I went in on my own.'],
     guestEnding:['走出一段，吆喝声听起来就舒服多了。','A little way down the lane, the cries were easier on my ears.']},
   traded:{
     scene:['一人挑了条穿过集市的小路，另一人跟着走，最后反倒在旧物摊前停得更久。','One picked a shortcut through the market. The one who followed ended up lingering longer at the secondhand stall.'],
     host:['我挑了条穿集市的近路，走了几步才发现人没跟上。','I picked a shortcut through the market. A few steps in, I realized I had lost my companion.'],
     guest:['本来只是跟着走，一只补过两次的旧篮子让我挪不开脚。','I was just tagging along until I saw a basket someone had mended twice.'],
     hostEnding:['折回去时，对方正研究一只旧篮子的补丁，我也蹲下看。','I doubled back and found the other traveler studying a patched basket. I crouched down too.'],
     guestEnding:['我把两种编法指给对方看，带路的人倒成了我。','I pointed out the two kinds of weave. Somehow I was the guide now.']},
   collaborated:{
     scene:['两人在集市帮摊主给一筐酸梨和一筐甜梨做了记号。','At the market they helped a stallholder mark two baskets of pears, one tart and one sweet.'],
     host:['我提议给两筐梨做记号，拿了根粉笔蹲在筐边。','I suggested marking the pear baskets and crouched beside them with a piece of chalk.'],
     guest:['我给摊主尝了半片梨，在酸的那只筐上拍了两下。','I tasted half a slice for the stallholder and tapped the sour basket twice.'],
     hostEnding:['我在酸的那筐画了个皱鼻子的小人，这下不用问了。','I drew a scrunched-up nose on the tart basket. Nobody had to ask after that.'],
     guestEnding:['有人照着那个皱鼻子的记号挑了一只，我特意瞧了瞧他的表情。','Someone picked a pear from the basket with the scrunched-up nose. I watched for the first bite.']},
 },
 music:{
   joined:{
     scene:['转角传来敲节拍的声音，一人招呼另一人留下来，各自试了几拍。','A beat came round the corner. One traveler beckoned the other over, and they each tried a few beats.'],
     host:['我跟着拍子敲栏杆，空了一拍，想听听旁边的人怎么接。','I tapped along on the rail and left a beat empty to hear what my companion would do.'],
     guest:['我等那只手停下才接，第一下响得过头了。','I waited for the other hand to stop. My first tap came out much too loud.'],
     hostEnding:['接过来的那一下重得很，我下意识也敲重了。','The answering tap was so loud that my next one came out louder too.'],
     guestEnding:['第二遍我放轻了点，这回刚好合上。','I went more softly the second time. We landed it together.']},
   declined:{
     scene:['有人邀同伴去合奏，对方听了一小段，摆摆手，独自往安静处走了。','One invited the other to play. After listening for a moment, the other waved and went somewhere quieter.'],
     host:['我用手指比了个拍子，问要不要一起敲。','I marked a beat with my fingers and asked the other traveler to join in.'],
     guest:['我站着听了一小段，今天实在不想接这个拍子。','I listened for a bit. I really did not feel like playing today.'],
     hostEnding:['对方摇头，我就自己把那几拍敲完了。','They shook their head, so I finished the phrase on my own.'],
     guestEnding:['我说想找个安静地方，那人就把路让给我了。','I said I needed a quiet spot. They stepped aside to let me through.']},
   traded:{
     scene:['一人哼了段短调，请同伴接下半句。接回来的是另一支调子，两人笑着把它唱完。','One hummed a tune and left half a phrase for the other. A different tune came back. Laughing, they finished that one.'],
     host:['我哼了半句，很得意地停下来，等人接。','I hummed half a phrase and stopped, rather pleased with myself, waiting for the rest.'],
     guest:['我根本不会那支曲，就把我会的半句接在后头。','I did not know that tune at all. I answered with half of one I did know.'],
     hostEnding:['接来的压根不是那首。可它挺顺耳，我就跟了下去。','It was the wrong song entirely. It sounded good, though, so I followed along.'],
     guestEnding:['对方真的跟着我唱了，唱到末尾我才敢笑出来。','They actually followed my tune. I made it to the last note before laughing.']},
   collaborated:{
     scene:['两人把一小段旋律一人分了半句，有人经过时便从头合一遍。','They split a little tune between them, half a phrase each, and played it through for a passerby.'],
     host:['我起了个低音，半句一到就收住，把后半句留给对方。','I started low and stopped at half a phrase, leaving the rest for the other traveler.'],
     guest:['我等低音一收便接上，连经过的人都停了一下。','I came in as the low note faded. Even a passerby stopped for a moment.'],
     hostEnding:['有人站着听，我竟然有点紧张，还好后半句接得稳。','Having a listener made me nervous. The answering phrase came in steady.'],
     guestEnding:['最后一个音散了我才发现，手还在腿上偷偷打拍子。','The last note had faded and I was still beating time on my knee.']},
 },
 garden:{
   joined:{
     scene:['一人招呼同伴去菜畦看看，两人在几株歪倒的豆苗旁蹲了下来。','One invited the other to the vegetable beds. They crouched beside a few leaning bean seedlings.'],
     host:['我想去看看豆苗，招呼那人来扶一下歪着的竹签。','I wanted to check the beans and waved the other traveler over to hold a crooked stake.'],
     guest:['我蹲下才看见土里有新芽，扶竹签时特意往外挪了一点。','I only saw the new shoot when I crouched down. I eased the stake away from it.'],
     hostEnding:['我把绳结松了半圈，小芽旁边就有空了。','I loosened the tie half a turn. That left room beside the shoot.'],
     guestEnding:['我松开手等了一会儿，那根竹签居然没倒。','I let go and waited. To my surprise the stake stayed upright.']},
   declined:{
     scene:['一人想下畦照看豆苗，同伴在泥地边停住，两人各走各的。','One wanted to check the beans. The other stopped at the muddy edge, and they went their separate ways.'],
     host:['我已经踩进泥里了，才回头问对方要不要一起看豆苗。','I had already stepped into the mud when I turned to ask if the other traveler wanted to see the beans.'],
     guest:['我看了眼湿泥，脚还是停在石边。这段路我想自己选。','I looked down at the wet mud and kept my shoes on the stone. I wanted to pick my own path.'],
     hostEnding:['那人没跟来。我在菜畦边蹲了一会儿，一个人把杂草拔了。','They stayed behind. I spent a while at the edge of the bed weeding by myself.'],
     guestEnding:['我招了招手，选了干燥的小路。','I gave a wave and took the dry path.']},
   traded:{
     scene:['一人带同伴绕进园子看叶子，原本跟在后面的那位先发现了叶背上的小虫。','One led the way into the garden to look at leaves. The follower was the first to spot a beetle underneath one.'],
     host:['我挑了一片最大的叶子给对方看，没想到那人只顾往叶背瞧。','I picked the biggest leaf to show the other traveler. They were more interested in its underside.'],
     guest:['那片叶子轻轻一抖。我低头看见一只甲虫，赶紧招手叫人过来。','The leaf gave a little shake. I bent down, spotted a beetle, and beckoned my companion over.'],
     hostEnding:['原来还有只小虫。我也弯下腰，让对方指给我看。','There was a beetle after all. I bent down and let the other traveler point it out.'],
     guestEnding:['它爬走了我们才直起腰，腰酸得两人都出了声。','We only stood when it crawled away. Both of us groaned at our stiff backs.']},
   collaborated:{
     scene:['两人拿细绳给豆苗搭了个小架子，留了个松松的结，好让新茎往上长。','They tied a small climbing frame for the beans, leaving one knot loose for the new stem.'],
     host:['我把两根竹条架成交叉，怎么腾手打结倒成了个问题。','I held two bamboo strips in a cross. Finding a spare hand to tie them was another matter.'],
     guest:['我从交叉处把绳穿过去，拿小指垫着，没让绳勒紧新茎。','I passed the string through the cross with my little finger under the loop to keep it off the stem.'],
     hostEnding:['对方一收绳，竹架就立住了。我终于能甩甩酸掉的手了。','My companion drew the string in and the frame stood. At last I could shake out my aching hands.'],
     guestEnding:['我把小指抽出来，那一圈正好容得下新茎。','I slipped my finger out. The loop had just enough room for the new stem.']},
 },
}
const practice:Record<EncounterPursuit,Record<'variation'|'sharing',OutingPassage>>={
 market:{
   variation:{
     scene:['两人向摊主借了小秤，轮流掂梨，再称一称各自猜得准不准。','They borrowed a scale from a stallholder, taking turns guessing a pear’s weight before weighing it.'],
     host:['我挑了只胖乎乎的梨，托在手上，觉得怎么也有半斤。','I balanced a plump pear in my palm. Surely it weighed half a pound.'],
     guest:['我押它比看起来轻，便把秤盘递过去。','I guessed it was lighter than it looked and passed over the scale pan.'],
     hostEnding:['秤杆一抬我就知道猜重了，忍不住又想挑一只。','One tilt of the beam told me my guess was high. I wanted another go.'],
     guestEnding:['我猜得近些，便把秤上那颗小星指给对方看。','My guess was closer. I pointed out the little mark on the beam.']},
   sharing:{
     scene:['两人守了一会儿梨摊，让路过的人掂梨猜重量。最先猜中的竟是个踮着脚的孩子。','They minded the pear stall for a while, inviting passersby to guess a pear’s weight. A child on tiptoe got it right first.'],
     host:['我举了只梨问谁来猜，一个小孩踮起脚把手伸得老高。','I held up a pear and asked for guesses. A child stood on tiptoe, one hand stretched high.'],
     guest:['我把秤放低，让那个孩子自己看秤杆平下去。','I lowered the scale so the child could watch the beam settle.'],
     hostEnding:['我还想提示，那孩子报的分量已经分毫不差了。','I was about to offer a hint when the child guessed the weight exactly.'],
     guestEnding:['看见秤杆平了，孩子喊得比吆喝的摊主还响。','When the beam leveled out, the child shouted louder than the stallholder.']},
 },
 music:{
   variation:{
     scene:['两人把一小段曲子改成三拍，试了两次才找到放慢的地方。','They tried a short tune in three beats. It took two goes to find where to slow down.'],
     host:['我试着把曲子改成三拍，第二小节多敲了一下。','I tried the tune in three beats and put an extra tap in the second bar.'],
     guest:['我抬着手没接那一下，把第三拍空着等了一等。','I held my hand up instead of matching that tap and let the third beat hang.'],
     hostEnding:['那点空隙一出来，我才听出曲子还能这样走。','That little pause let me hear another way the tune could go.'],
     guestEnding:['我想留住那个停顿，于是又从头敲了一遍。','I wanted to keep the pause, so I played it over from the beginning.']},
   sharing:{
     scene:['两人在拐角为歇脚的人奏了一曲。一双沾泥的靴子先踩上了拍子。','They played a tune for people resting on the corner. A pair of muddy boots was the first to tap along.'],
     host:['我朝歇脚的几个人问了一声，等他们点头才起调。','I asked the people resting there and waited for a nod before starting the tune.'],
     guest:['我本来只顾盯着同伴的手，听到靴底敲地才发现有人跟拍。','I was watching my companion’s hand until a boot heel tapped in time.'],
     hostEnding:['那双靴子踩得比我还稳，我跟着它把最后一节奏完了。','Those boots kept steadier time than I did. I followed them through the final bar.'],
     guestEnding:['曲子停了，鞋跟还多敲了一下，我俩听见都乐了。','The tune ended. One heel tapped once more and we both grinned.']},
 },
 garden:{
   variation:{
     scene:['两人沿菜畦摸了摸土，试着用两只不同大小的勺子给豆苗浇水。','They felt the soil along the bed and tried watering the beans with two different-sized spoons.'],
     host:['我舀了大半勺，一倒下去水就往畦外跑。','I gave the beans most of a large spoonful. The water ran straight over the edge.'],
     guest:['我拿小勺在土里一点点转，让水往根旁边渗。','I worked a small spoon in the soil so the water would soak in beside the roots.'],
     hostEnding:['我把大勺搁下，等那道湿痕慢慢往里走。','I set my large spoon down and waited for the wet patch to creep inward.'],
     guestEnding:['指尖一探，底下的土终于凉了。我让同伴也试试。','The soil underneath was finally cool. I beckoned my companion to feel it too.']},
   sharing:{
     scene:['两人把园里留下的豆种分成小纸包，请路过的人带一包去种。','They divided spare bean seeds into paper packets for passersby to take home and plant.'],
     host:['我叠好纸包，往每包里数了三颗豆种。','I folded the packets and counted three beans into each one.'],
     guest:['我在纸包上画了三颗歪歪的豆子，一个路人停下来问能不能带走。','I drew three lopsided beans on a packet. A passerby stopped to ask if they could take it.'],
     hostEnding:['那人把纸包小心塞进衣兜，我又折开一张新纸。','They tucked the packet carefully into a pocket. I unfolded another sheet of paper.'],
     guestEnding:['我指了指图，叮嘱要埋浅些，送出去的时候竟有点舍不得。','I pointed at the drawing and said to sow them shallow. I was a little sorry to see them go.']},
 },
}
// The preceding errand supplies the materials for these detours. A visit to
// the same place can unfold differently after handling cards, paper or leaves.
const detours:Record<EncounterPursuit,Record<'lantern'|'leaves',OutingPassage>>={
 market:{
   lantern:{
     scene:['到了集市，两人在卖旧灯罩的摊子前举起两张色纸，隔着纸看街上的人。','At the market they held two colored sheets up to the light at a lampshade stall and watched people through them.'],
     host:['我在旧灯罩摊上举起一张蓝纸，整条街都像泡进了水里。','I held a blue sheet up at the lampshade stall. The whole street looked underwater.'],
     guest:['我挑了张黄纸，把一角搭在那片蓝上，等路人走过去。','I picked a yellow sheet and overlapped a corner with the blue one, waiting for someone to walk past.'],
     hostEnding:['有人从重叠的那一角走过，脸绿了一下，我差点笑出声。','A face passed across the overlap and flashed green. I had to stifle a laugh.'],
     guestEnding:['我把两张纸错开半寸，街上的绿色就只剩一条细缝。','I slid the sheets apart a little. The green street shrank to a sliver.']},
   leaves:{
     scene:['路过香草摊，两人请摊主蒙住标签，互相猜手里是哪一种叶子。','At a herb stall they asked the seller to cover the labels and took turns guessing the leaves by scent.'],
     host:['我请摊主盖住名字，揉了揉一片叶子，先给那人闻。','I asked the herb seller to hide the names and rubbed a leaf for the other traveler to smell.'],
     guest:['我一口咬定是薄荷，闻第二回才想起早上喝过的紫苏茶。','I said mint straight away. The second sniff reminded me of shiso tea.'],
     hostEnding:['摊主揭开标签的时候，我发现自己猜的也不对。','The seller uncovered the label. It turned out my guess had been wrong too.'],
     guestEnding:['我把名字念了一遍，走出老远，手指上还留着那股气味。','I said the name aloud. A long way down the lane I could still smell it on my fingers.']},
 },
 music:{
   lantern:{
     scene:['两人发现檐下挂着几枚小铃，用指背轻碰铃口，试着让高音接上低音。','They found little bells under an eave and tapped their rims with their knuckles, trying a high note after a low one.'],
     host:['我听见檐下的铃声，挑了一枚声音最低的，轻轻碰了一下。','I heard the bells under the eave and gave the lowest one a gentle tap.'],
     guest:['我以为短的那枚音最高，碰了才知道，藏在后头的那枚还高些。','I thought the shortest bell would be highest, until I tried the one tucked behind it.'],
     hostEnding:['等高音散了，我的那一下低音还在响。','The high note faded while my low one was still ringing.'],
     guestEnding:['我没急着再碰它，光听那两个尾音混在一起就够了。','I left the bells alone and listened to the two notes fading together.']},
   leaves:{
     scene:['长椅边有人教吹叶哨，两位旅人各挑了一片叶。最先响起来的声音像一声喷嚏。','Someone beside the bench was teaching leaf whistles. The travelers picked a leaf each. The first sound was rather like a sneeze.'],
     host:['我把草叶夹在两只拇指中间，使足劲，嘴边只漏出一口气。','I held a blade of grass between my thumbs and blew hard. All I got was air escaping past my mouth.'],
     guest:['我把掌心收拢了一点，忽然吹出一声短得像喷嚏的响。','I cupped my hands a little closer. Out came a squeak as short as a sneeze.'],
     hostEnding:['我照着对方的手势又试了一遍，这才听见一点尖音。','I copied the way the other traveler held their hands. This time I heard a thin note.'],
     guestEnding:['我本想再吹长些，偏偏自己先笑漏了气。','I wanted to hold the note longer but started laughing and lost my breath.']},
 },
 garden:{
   lantern:{
     scene:['两人去园里看花，一只小蛾子歇在花苞边，两人都收了手，等它自己飞走。','They went to see the flowers. A small moth was resting beside a bud. Both held their hands back and waited for it to fly.'],
     host:['我想给那人指一朵快开的花，指尖停住了。花苞旁还歇着一只小蛾子。','I went to point out a bud about to open and stopped my finger short. A little moth was resting beside it.'],
     guest:['我跟着蹲下来。起先我以为那就是一片颜色浅些的花瓣。','I crouched down too. At first I took the moth for a paler petal.'],
     hostEnding:['它总算飞走了，我俩这才敢凑近看那朵花。','It finally flew, and only then did we lean closer to the flower.'],
     guestEnding:['那片“花瓣”扑棱一下飞起来，我也吓了一跳。','The “petal” fluttered off and made me jump.']},
   leaves:{
     scene:['两人在园里找了几片不同的落叶，沾清水按在石头上，等水印慢慢淡掉。','In the garden they dipped a few fallen leaves in water and pressed them onto a stone, watching the prints fade.'],
     host:['我捡了片边上带齿的叶子，沾清水，把它按在石头上。','I picked a toothed leaf, dipped it in water, and pressed it against a stone.'],
     guest:['我挑了最圆的一片，把水印并排按在那条锯齿边旁。','I chose the roundest leaf I could find and put its print beside the jagged one.'],
     hostEnding:['我舍不得去摸那道水印，结果它自己一点点没了。','I left the print untouched, reluctant to spoil it. It faded on its own.'],
     guestEnding:['圆印先干。我还想重来一回，对方已经在找下一片叶了。','The round print dried first. I wanted another go, and my companion was already looking for another leaf.']},
 },
}
const unfinishedInvitation:Record<EncounterPursuit,OutingPassage>={
 market:{
   scene:['一人想趁摊子还开着去逛逛，另一人挂着刚搁下的事，坐在原地歇了会儿。','One wanted to catch the market before it closed. Still thinking about what they had set aside, the other sat and rested.'],
   host:['我看摊主还没收摊，就问要不要一起赶过去。','The stalls were still open. I asked if the other traveler wanted to catch them.'],
   guest:['我心里还惦记着刚搁下的事，坐下来，冲对方指了指集市那边。','I was still thinking about our unfinished errand. I sat down and gestured for my companion to go ahead.'],
   hostEnding:['我本想说声“走嘛”，看见对方坐下，又把话咽回去了。','I nearly said “come on.” Seeing them sit down, I let the words go.'],
   guestEnding:['看那人走进摊子，我松了口气，容我在这儿发会儿呆。','I watched them go into the market and took a breath. I needed a moment to sit with my thoughts.']},
 music:{
   scene:['远处有人试音，一人想过去听，另一人说这会儿心思收不回来，让同伴先去。','Someone was warming up in the distance. One wanted to listen. The other said their thoughts were elsewhere and waved them on.'],
   host:['我听见试音，朝声响那边偏了偏头，想叫同伴一道去。','I heard someone warming up and tilted my head toward the sound, inviting my companion along.'],
   guest:['我脑子里还在打转，就实话说，这会儿连一首曲子也听不进去。','My thoughts were still going in circles. I said honestly that even a tune would pass me by right now.'],
   hostEnding:['对方说想坐坐。我一个人听了半支曲，倒也挺好。','They wanted to sit for a while. I listened to half a tune on my own, which was nice too.'],
   guestEnding:['那人的脚步远了。我在原地等了一会儿，才起身往回走。','Their footsteps receded. I stayed a little longer before heading home.']},
 garden:{
   scene:['一人想绕远去看花圃，另一人想早点回去，于是就在近路的岔口别了。','One wanted to take the long way past the flower beds. The other wanted to head back early, so they parted at the shortcut.'],
   host:['我正想绕园子走，那人指着近路，问我介不介意各走各的。','I was thinking of walking around the garden when my companion pointed to the shortcut and asked if we could part there.'],
   guest:['我把没做完的事翻来覆去想，实在没心思绕路看花。','The unfinished bit kept turning over in my head. I had little appetite for a detour through the flowers.'],
   hostEnding:['我说“下回见”，沿自己的路去看了花圃。','I said “see you around” and took my own way to the flower beds.'],
   guestEnding:['那人往园子去了，我也终于慢下来，沿近路走回去。','They set off for the garden. I finally let myself slow down on the shortcut home.']},
}
const sharedPracticeRecall:Record<EncounterPursuit,Record<'first'|'variation'|'sharing',Bilingual>>={
 market:{
   first:['散步又绕到了集市，隔着人群都听得见卖梨的吆喝。','Our walk took us back to the market. We could hear the pear seller over the crowd. '],
   variation:['给两筐梨做过记号之后，我对这些梨子的分量也好奇起来了。','Ever since we marked those pear baskets, I had been curious how much the fruit weighed. '],
   sharing:['我们自己掂过梨、猜过分量，这回也想听听别人的猜法。','We had tried guessing the weight of pears ourselves. Now I wanted to hear someone else’s guess. '],
 },
 music:{
   first:['路过转角，我们自然又聊到了曲子。','At the corner, we fell to talking about tunes again. '],
   variation:['那段一人半句的曲子，这回我们想换个拍子试试。','We wanted to try a different beat under the tune we had split into half phrases. '],
   sharing:['那次改成三拍的地方我还记得，这回多了几个听的人。','I remembered where we had put in the three-beat phrase. This time we had an audience. '],
 },
 garden:{
   first:['我们又绕去了园子，两个人脚上都沾了泥。','We made our way back to the garden and both got mud on our shoes. '],
   variation:['给豆苗搭过架子，我就总惦记着畦里的土干没干。','Since we built the beans a frame, I had been wondering whether the bed was drying out. '],
   sharing:['上次试过怎么让水渗进豆苗根边，这回有人问种子该怎么下。','We had tried soaking water into the bean roots. Today someone asked about planting seeds. '],
 },
}
const afterErrand:Record<EncounterPursuit,Bilingual>={
 market:['那之后，话题转到了集市。','After that, the market came up. '],
 music:['后来，我们聊起了音乐。','Afterwards, we got to talking about music. '],
 garden:['再后来，我们说起了园里的花草。','Later on, we got to talking about the garden. '],
}
const familiarOuting:Record<EncounterPursuit,Bilingual>={
 market:['我俩一道逛过，知道从哪条小路进去。','We had been to the market together and knew the little way in. '],
 music:['我们一起试过曲子，还想再合一段。','We had played together and fancied another tune. '],
 garden:['这园子我们一起逛过，我惦记着那些豆苗。','We had visited the garden together. I wondered how the beans were getting on. '],
}
export function encounterPassage(event: EncounterEvent, language: 'zh'|'en') {
  if(event.scene){
    const index=language==='zh'?0:1
    const {opening,outcome}=event.scene,recorded=recordedOpenings[opening]
    const ending=recorded.results[outcome]!
    const recall=event.resumed?resumedMeeting[event.activity]:event.repeat&&event.previousActivity?priorMeeting[event.previousActivity]:undefined
    const joiner=language==='en'?' ':''
    const scene=locations[event.world][event.activity][index]+recorded.scene[index]+joiner+ending[index]
    if(event.social){
      const {pursuit,exchange,initiative,influence}=event.social
      const story=event.social.step?practice[pursuit][event.social.step]:
        exchange==='joined'&&event.activity!=='postcards'?detours[pursuit][event.activity]:
        exchange==='declined'&&outcome==='deferred'?unfinishedInvitation[pursuit]:outings[pursuit][exchange]
      const host=initiative===event.role
      const moment=(host?story.host:story.guest)[index],ending=(host?story.hostEnding:story.guestEnding)[index]
      let leadIn=recall?.[index]??''
      if(influence==='changed_turn')leadIn=host?(index?'We went our separate ways last time. This time I picked where to go. ':'上回我们分开走了。这次轮到我挑地方。'):(index?'We split up last time. I let the other traveler choose where to go today. ':'上回我们没走到一块儿。今天我等对方先挑。')
      if(influence==='kept_practice')leadIn=sharedPracticeRecall[pursuit][event.social.step??'first'][index]
      if(event.resumed&&recall){
        if(influence==='changed_turn')leadIn=host?(index?'I got to choose where to go. ':'这次由我选去处。'):(index?'I let my companion choose where to go. ':'这次我等对方先挑。')
        if(!influence)leadIn=''
        if(influence==='kept_practice'&&!event.social.step)leadIn=familiarOuting[pursuit][index]
        leadIn=recall[index]+afterErrand[pursuit][index]+leadIn
      }else if(recall&&!influence){
        leadIn=recall[index]+afterErrand[pursuit][index]
      }
      return {scene:scene+joiner+story.scene[index],reflection:leadIn+moment+joiner+ending,moment,ending}
    }
    const moment=recorded[event.role][index],finish=closingNotes[event.activity][outcome][event.role][index]
    return {scene,reflection:(recall?.[index]??'')+moment+joiner+finish,moment,ending:finish}
  }
  // Both journals must preserve the same scene on refresh and when switching languages.
  const variant = parseInt(event.id.slice(-1), 16) % 2
  const passage = passages[event.activity][variant][language]
  const opening = event.repeat && event.previousActivity ? recognition[language][event.previousActivity] : ''
  return { scene: passage.scene, reflection: opening + passage[event.role],moment:passage[event.role],ending:passage[event.role] }
}
