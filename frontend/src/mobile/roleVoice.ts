import type { Person, VoiceTimbre } from '../model'

export type ReadingVoice = NonNullable<Person['readingVoice']>
export type VoiceProfile = Partial<Pick<Person, 'name' | 'relation' | 'age' | 'years' | 'readingVoice' | 'voiceTimbre'>>

// Only exact, unambiguous relationship labels. Do not inspect a real name,
// appearance, memories, or what the character calls the user.
const female = new Set([
  '妈妈','媽咪','媽媽','媽','妈','母亲','老妈','娘','阿妈','妈咪','奶奶','外婆','姥姥','祖母','外祖母','婆婆','岳母',
  '姐姐','妹妹','姐','妹','女儿','孙女','外孙女','姑姑','姑妈','阿姨','姨妈','婶婶','舅妈','嫂子','媳妇','爱妻','闺女','姥娘','堂姐','堂妹','表姐','表妹','侄女','外甥女','大姐','小妹','妻子','老婆','女朋友','太太','女友',
  'mother','mom','mum','mommy','grandma','grandmother','maternal grandmother','paternal grandmother','granny','nana','sister','older sister','younger sister','daughter','granddaughter','aunt','wife','girlfriend',
])
const male = new Set([
  '爸爸','爸','父亲','老爸','爹','爹爹','阿爸','爹地','爷爷','外公','姥爷','祖父','外祖父','公公','岳父',
  '哥哥','弟弟','哥','弟','儿子','孙子','外孙','叔叔','舅舅','伯伯','姑父','姨父','堂哥','堂弟','表哥','表弟','侄子','外甥','大哥','小弟','丈夫','老公','男朋友','先生','男友',
  'father','dad','daddy','grandpa','grandfather','maternal grandfather','paternal grandfather','granddad','grandad','brother','older brother','younger brother','son','grandson','uncle','husband','boyfriend',
])

function speaker(profile?: VoiceProfile) {
  const choice = profile?.readingVoice
  if (choice === 'male' || choice === 'female') return { voice: choice, source: 'manual' } as const
  for (const field of [profile?.relation, profile?.name]) {
    const label = field?.trim().toLowerCase() ?? ''
    if (female.has(label)) return { voice: 'female', source: 'relationship' } as const
    if (male.has(label)) return { voice: 'male', source: 'relationship' } as const
  }
  return { voice: 'female', source: 'default' } as const
}

// A complete span describes the age being remembered. A single year may refer
// to any event, so never subtract it from today or guess from a birthday.
function automaticTimbre(profile?: VoiceProfile): VoiceTimbre {
  const span = profile?.years?.trim().match(/^(\d{4})\s*年?\s*(?:[-–—~～至到]|to)\s*(\d{4})\s*年?$/i)
  if (span) {
    const start = Number(span[1]), end = Number(span[2])
    const years = end - start
    if (start > 0 && end <= new Date().getFullYear() && years >= 0 && years <= 125) {
      return years < 30 ? 'bright' : years >= 60 ? 'deep' : 'warm'
    }
  }
  if (profile?.age === 'child' || profile?.age === 'youth') return 'bright'
  if (profile?.age === 'elder') return 'deep'
  return 'warm'
}

export function roleVoice(profile?: VoiceProfile) {
  const timbre = profile?.voiceTimbre ?? automaticTimbre(profile)
  return { ...speaker(profile), timbre } as const
}
