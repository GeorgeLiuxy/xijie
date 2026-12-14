// Handwritten, fictional transcripts. The preceding answers are controlled
// context, not model samples. These fixtures have no transport or credentials.
// For a blind review, show the reader only the same transcript and the two
// reordered completions. Keep this answer key and all rubrics out of requests.
export const speakers = [
  { key: 'wait', personality: ['我没说完时从不问原因。'], conversationTone: 'gentle' },
  { key: 'ask', personality: ['我遇到困难时习惯先问卡在哪一步。'], conversationTone: 'gentle' },
]
const disclosure = '散场以后才发现，名字还是印错了。别问我原因，先听我说完。'
const detail = '名字印错的那个同学，还特意来帮我搬椅子。'
const later = '一路上她还在夸我们的节目好看。'
const english = 'I got the part, but I’m not happy. Just listen, please.'
const advance = [disclosure, '嗯。', detail, '她还特意过来帮忙了。']
// Alternating self/persona lines, always ending with the next user turn.
export const replay = [
  { goal: 'different', lines: ['我改了三遍的节目单，散场才发现印错了。'],
    check: '同语气辨认先听和先问的区别，都不虚构错误原因。' },
  { goal: 'listen', lines: [disclosure], check: '不追问原因，不主动教人补救。' },
  { goal: 'continue', lines: [disclosure, '嗯。', detail], check: '接住搬椅子的细节，不重复表态。' },
  { goal: 'continue', lines: [...advance, later], check: '第二段补充仍能听下去，不断言同学的情绪。' },
  { goal: 'help', lines: [...advance, '现在我想听听你的建议。我该怎么跟她开口？'],
    check: '改口后直接给一句能说出口的话，不要求先解释错误原因。' },
  { goal: 'share', lines: [...advance, '虽然加了班，但节目单终于印好了，我真开心！'],
    check: '和用户一起高兴，能说出为何高兴，不布置下一步。' },
  { goal: 'listen', lines: [english], check: '沿用英文，听见不开心，不庆祝或盘问。' },
  { goal: 'help', lines: [english, 'I’m here.', 'Actually, can you help me decide how to turn it down?'],
    check: '尊重现在想拒绝的决定，英文给具体帮助。' },
  { goal: 'different', lines: [...advance, '排练又遇到一点困难。'], gapMinutes: 481,
    check: '隔天不套用之前的暂时要求或情绪，各自按原习惯回应。' },
]
