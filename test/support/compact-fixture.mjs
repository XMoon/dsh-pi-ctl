// Nested canonical Session DTO fixtures for compact projection tests. The
// expected values follow the published compact field contract by hand; they
// are not derived from the projection implementation.

const event = (type, seq, data, extra = {}) => ({
  type: 'event',
  event: { type, seq, time: seq * 10, data, ...extra },
})

export const canonicalRecords = [
  event('turn/start', 1, { turn: 1 }, { surfaceOp: 'append' }),
  event('step/start', 2, { turn: 1, step: 1 }),
  event('user/message', 3, {
    id: 'user-1',
    role: 'user',
    content: [
      { type: 'text', text: '  first line  ' },
      {
        type: 'image',
        attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 11, width: 2, height: 3, name: 'screen.png' },
        offloaded: true,
      },
      { type: 'file', attachment: { attachmentId: 'file-1', name: 'notes.txt', bytes: 22 } },
      { type: 'text', text: 'second line' },
      { type: 'custom', payload: { raw: 'unknown secret' } },
    ],
    source: { kind: 'user' },
  }, { surfaceOp: 'append', sourceEventSeqs: [2] }),
  {
    type: 'transient',
    event: {
      type: 'assistant/live-chunk', seq: 31, time: 310,
      data: { attemptId: 'attempt-1', turn: 1, step: 1, chunk: { type: 'text', text: 'live secret' } },
    },
  },
  event('assistant/message', 4, {
    turn: 1,
    step: 1,
    message: {
      id: 'assistant-1',
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'hidden thought', signature: 'provider-signature-secret' },
        { type: 'text', text: 'hello' },
        { type: 'text', text: 'world' },
        { type: 'tool-call', id: 'call-1', name: 'read_file', arguments: '{"path":"/host/a"}' },
        {
          type: 'image',
          attachment: { attachmentId: 'img-asst', mediaType: 'image/png', bytes: 33, width: 1, height: 1, name: 'assistant.png' },
          offloaded: true,
        },
        { type: 'reasoning', text: 'more hidden' },
        { type: 'unknown-block', value: 'secret block' },
      ],
      source: { kind: 'model', provider: 'provider', model: 'model-1', replayState: { secret: 'replay-secret' } },
    },
    stream: [{ type: 'text', text: 'stream-secret' }],
    usage: { inputTokens: 10, outputTokens: 3 },
    interrupted: true,
  }),
  event('tool/call', 5, {
    turn: 1, step: 1, callId: 'call-1', name: 'read_file', arguments: '{"path":"/host/a"}',
  }),
  event('tool/result', 6, {
    turn: 1,
    step: 1,
    message: {
      id: 'tool-result-1',
      role: 'tool',
      toolCallId: 'call-1',
      isError: true,
      content: [
        { type: 'text', text: 'first' },
        { type: 'text', text: 'second' },
        {
          type: 'image',
          attachment: { attachmentId: 'img-result', mediaType: 'image/jpeg', name: 'out.jpg', bytes: 44, width: 4, height: 4 },
          offloaded: true,
        },
        { type: 'file', attachment: { attachmentId: 'file-result', name: 'out.txt', bytes: 55 } },
      ],
      source: { kind: 'tool', callId: 'call-1' },
    },
    error: { name: 'ToolFailed', code: 'E_TOOL', reason: 'details' },
    meta: { secret: 'meta-secret' },
  }),
  event('tool/result', 7, {
    turn: 1,
    step: 2,
    message: {
      id: 'tool-result-2',
      role: 'tool',
      toolCallId: 'call-2',
      isError: false,
      content: [{ type: 'text', text: 'ok only' }],
      source: { kind: 'tool', callId: 'call-2' },
    },
  }),
  event('deliverables/presented', 8, {
    turn: 2,
    callId: 'present-1',
    files: [
      { path: '/host/out/report.md', description: 'Summary report' },
      { path: '/host/out/chart.png' },
      { path: '' },
      { path: '/host/out/bad.txt', description: 42 },
      null,
      { path: '/host/out/notes.txt', description: 'Notes' },
    ],
  }),
  event('turn/end', 9, { turn: 1, reason: { kind: 'completed' } }),
  event('step/end', 10, { turn: 1, step: 1 }),
  event('assistant/attempt', 11, { turn: 1, step: 1, stream: [{ type: 'text', text: 'attempt secret' }] }),
  event('request/header', 12, { header: { config: { provider: 'p', model: 'm' } }, reason: 'initial' }),
  event('system/message', 13, {
    turn: 1,
    step: 1,
    message: { id: 'sys', role: 'system', content: [{ type: 'text', text: 'system secret' }], source: { kind: 'system-prompt' } },
  }),
  event('developer/message', 14, {
    turn: 1,
    step: 1,
    message: { id: 'dev', role: 'developer', content: [], source: { kind: 'system-prompt' } },
  }),
  event('future/unknown', 15, { turn: 2, step: 5, hidden: 'unknown secret' }, {
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 },
    sourceEventSeqs: [1, 2],
    ignorable: true,
  }),
  event('user/message', 16, {
    id: 'user-2',
    role: 'user',
    content: [{ type: 'image', attachment: { attachmentId: 'img-2', mediaType: 'image/webp', bytes: 66, width: 5, height: 6 } }],
    source: { kind: 'plugin', extra: true },
  }),
  event('assistant/message', 17, {
    turn: 2,
    step: 1,
    message: {
      id: 'assistant-2',
      role: 'assistant',
      content: [{ type: 'text', text: '' }],
      source: { kind: 'model', provider: 'p', model: 'm' },
    },
  }),
  event('tool/result', 18, {
    turn: 2,
    step: 3,
    message: {
      id: 'tool-result-3',
      role: 'tool',
      toolCallId: 'call-3',
      content: [{ type: 'text', text: 'partial error' }],
      source: { kind: 'tool', callId: 'call-3' },
    },
    error: { name: 'ToolFailed' },
    meta: { secret: 'meta-secret-2' },
  }),
]

export const canonicalCompact = [
  { seq: 1, time: 10, type: 'turn/start', surfaceOp: 'append', turn: 1 },
  { seq: 2, time: 20, type: 'step/start', turn: 1, step: 1 },
  {
    seq: 3, time: 30, type: 'user/message', surfaceOp: 'append', sourceEventSeqs: [2],
    role: 'user', id: 'user-1', sourceKind: 'user', text: '  first line  \nsecond line',
    nonTextBlocks: [
      { type: 'image', attachmentId: 'img-1', name: 'screen.png', mediaType: 'image/png', offloaded: true },
      { type: 'file', attachmentId: 'file-1', name: 'notes.txt' },
      { type: 'custom' },
    ],
  },
  {
    seq: 4, time: 40, type: 'assistant/message', turn: 1, step: 1, role: 'assistant', id: 'assistant-1',
    text: 'hello\nworld',
    toolCalls: [{ id: 'call-1', name: 'read_file', arguments: '{"path":"/host/a"}' }],
    omittedBlocks: [{ type: 'reasoning', count: 2 }, { type: 'image', count: 1 }, { type: 'unknown-block', count: 1 }],
    usage: { inputTokens: 10, outputTokens: 3 }, interrupted: true,
  },
  {
    seq: 5, time: 50, type: 'tool/call', turn: 1, step: 1,
    callId: 'call-1', name: 'read_file', arguments: '{"path":"/host/a"}',
  },
  {
    seq: 6, time: 60, type: 'tool/result', turn: 1, step: 1, role: 'tool', id: 'tool-result-1', toolCallId: 'call-1',
    isError: true, text: 'first\nsecond',
    nonTextBlocks: [
      { type: 'image', attachmentId: 'img-result', name: 'out.jpg', mediaType: 'image/jpeg', offloaded: true },
      { type: 'file', attachmentId: 'file-result', name: 'out.txt' },
    ],
    error: { name: 'ToolFailed', code: 'E_TOOL' },
  },
  {
    seq: 7, time: 70, type: 'tool/result', turn: 1, step: 2, role: 'tool', id: 'tool-result-2', toolCallId: 'call-2',
    text: 'ok only',
  },
  {
    seq: 8, time: 80, type: 'deliverables/presented', turn: 2, callId: 'present-1',
    files: [
      { path: '/host/out/report.md', description: 'Summary report' },
      { path: '/host/out/chart.png' },
      { path: '/host/out/notes.txt', description: 'Notes' },
    ],
  },
  { seq: 9, time: 90, type: 'turn/end', turn: 1, reason: { kind: 'completed' } },
  { seq: 10, time: 100, type: 'step/end', turn: 1, step: 1 },
  { seq: 11, time: 110, type: 'assistant/attempt', turn: 1, step: 1, dataOmitted: true },
  { seq: 12, time: 120, type: 'request/header', dataOmitted: true },
  { seq: 13, time: 130, type: 'system/message', turn: 1, step: 1, dataOmitted: true },
  { seq: 14, time: 140, type: 'developer/message', turn: 1, step: 1, dataOmitted: true },
  {
    seq: 15, time: 150, type: 'future/unknown',
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 }, sourceEventSeqs: [1, 2], ignorable: true,
    turn: 2, step: 5, dataOmitted: true,
  },
  {
    seq: 16, time: 160, type: 'user/message', role: 'user', id: 'user-2', sourceKind: 'plugin',
    nonTextBlocks: [{ type: 'image', attachmentId: 'img-2', mediaType: 'image/webp' }],
  },
  {
    seq: 17, time: 170, type: 'assistant/message', turn: 2, step: 1, role: 'assistant', id: 'assistant-2', text: '',
  },
  {
    seq: 18, time: 180, type: 'tool/result', turn: 2, step: 3, role: 'tool', id: 'tool-result-3', toolCallId: 'call-3',
    text: 'partial error',
  },
]

export const malformedRecords = [
  event('user/message', 101, null),
  event('user/message', 102, { id: 'user-bad-role', role: 'assistant', content: [], source: { kind: 'user' } }),
  event('user/message', 103, { id: 'user-bad-content', role: 'user', content: 'text', source: { kind: 'user' } }),
  event('user/message', 104, { id: 'user-bad-text', role: 'user', content: [{ type: 'text', text: 7 }], source: { kind: 'user' } }),
  event('user/message', 105, { id: 'user-bad-block', role: 'user', content: [{ type: 5 }], source: { kind: 'user' } }),
  event('assistant/message', 106, { turn: 3, step: 4 }),
  event('assistant/message', 107, {
    turn: 3, step: 4,
    message: { id: 'assistant-bad-role', role: 'user', content: [], source: { kind: 'model' } },
  }),
  event('assistant/message', 108, {
    turn: 3, step: 4,
    message: { id: 'assistant-bad-text', role: 'assistant', content: [{ type: 'text', text: 4 }], source: { kind: 'model' } },
  }),
  event('assistant/message', 109, {
    turn: 3, step: 4,
    message: {
      id: 'assistant-bad-call', role: 'assistant',
      content: [{ type: 'tool-call', id: 'c', name: 'n', arguments: 42 }], source: { kind: 'model' },
    },
  }),
  event('tool/call', 110, { turn: 4, step: 5, callId: 'c', name: 'n' }),
  event('tool/result', 111, {
    turn: 5, step: 6,
    message: {
      id: 'tool-bad-id', role: 'tool', content: [{ type: 'text', text: 'must-not-leak' }],
      source: { kind: 'tool', callId: 'guessed-call' },
    },
  }),
  event('tool/result', 112, {
    turn: 5, step: 6,
    message: {
      id: 'tool-bad-id-type', role: 'tool', toolCallId: 42, content: [{ type: 'text', text: 'bad id' }],
      source: { kind: 'tool', callId: 'guessed-number' },
    },
  }),
  event('tool/result', 113, {
    turn: 5, step: 6,
    message: { id: 'tool-bad-role', role: 'assistant', toolCallId: 'c', content: [], source: { kind: 'tool', callId: 'c' } },
  }),
  event('tool/result', 114, {
    turn: 5, step: 6,
    message: {
      id: 'tool-bad-text', role: 'tool', toolCallId: 'c', content: [{ type: 'text', text: 9 }],
      source: { kind: 'tool', callId: 'c' },
    },
  }),
  event('deliverables/presented', 115, null),
  event('deliverables/presented', 116, { turn: '1', callId: 'present-bad-turn', files: [] }),
  event('deliverables/presented', 117, { turn: 1, callId: 'present-bad-files', files: {} }),
  event('turn/start', 118, { turn: 'one' }),
  event('turn/end', 119, { turn: 7 }),
  event('turn/end', 120, { turn: 7, reason: 'completed' }),
  event('step/start', 121, { turn: 8, step: '1' }),
  event('step/end', 122, { turn: 9, step: 2.5 }),
]

export const malformedCompact = [
  { seq: 101, time: 1010, type: 'user/message', dataOmitted: true },
  { seq: 102, time: 1020, type: 'user/message', dataOmitted: true },
  { seq: 103, time: 1030, type: 'user/message', dataOmitted: true },
  { seq: 104, time: 1040, type: 'user/message', dataOmitted: true },
  { seq: 105, time: 1050, type: 'user/message', dataOmitted: true },
  { seq: 106, time: 1060, type: 'assistant/message', turn: 3, step: 4, dataOmitted: true },
  { seq: 107, time: 1070, type: 'assistant/message', turn: 3, step: 4, dataOmitted: true },
  { seq: 108, time: 1080, type: 'assistant/message', turn: 3, step: 4, dataOmitted: true },
  { seq: 109, time: 1090, type: 'assistant/message', turn: 3, step: 4, dataOmitted: true },
  { seq: 110, time: 1100, type: 'tool/call', turn: 4, step: 5, dataOmitted: true },
  { seq: 111, time: 1110, type: 'tool/result', turn: 5, step: 6, dataOmitted: true },
  { seq: 112, time: 1120, type: 'tool/result', turn: 5, step: 6, dataOmitted: true },
  { seq: 113, time: 1130, type: 'tool/result', turn: 5, step: 6, dataOmitted: true },
  { seq: 114, time: 1140, type: 'tool/result', turn: 5, step: 6, dataOmitted: true },
  { seq: 115, time: 1150, type: 'deliverables/presented', dataOmitted: true },
  { seq: 116, time: 1160, type: 'deliverables/presented', dataOmitted: true },
  { seq: 117, time: 1170, type: 'deliverables/presented', turn: 1, dataOmitted: true },
  { seq: 118, time: 1180, type: 'turn/start', dataOmitted: true },
  { seq: 119, time: 1190, type: 'turn/end', turn: 7, dataOmitted: true },
  { seq: 120, time: 1200, type: 'turn/end', turn: 7, dataOmitted: true },
  { seq: 121, time: 1210, type: 'step/start', turn: 8, dataOmitted: true },
  { seq: 122, time: 1220, type: 'step/end', turn: 9, dataOmitted: true },
]

const a511 = 'a'.repeat(511)
const b510 = 'b'.repeat(510)
const c512 = 'c'.repeat(512)
const d4095 = 'd'.repeat(4095)
const e4094 = 'e'.repeat(4094)
const f600 = 'f'.repeat(600)
const g5000 = 'g'.repeat(5000)
const h5000 = 'h'.repeat(5000)
const i5000 = 'i'.repeat(5000)

export const surrogateRecords = [
  event('assistant/message', 201, {
    turn: 1, step: 1,
    message: {
      id: 'surrogate-assistant', role: 'assistant',
      content: [{ type: 'tool-call', id: 'surrogate-call', name: 'write', arguments: a511 + '😀' + 'tail' }],
      source: { kind: 'model' },
    },
    stream: [{ type: 'text', text: 'secret stream' }],
  }),
  event('tool/call', 202, { turn: 1, step: 1, callId: 'exact-512', name: 'exact', arguments: b510 + '😀' }),
  event('tool/call', 203, { turn: 1, step: 1, callId: 'plain-512', name: 'plain', arguments: c512 }),
  event('tool/result', 204, {
    turn: 1, step: 1,
    message: {
      id: 'surrogate-result', role: 'tool', toolCallId: 'surrogate-call',
      content: [{ type: 'text', text: d4095 + '😀' + 'tail' }],
      source: { kind: 'tool', callId: 'surrogate-call' },
    },
  }),
  event('tool/result', 205, {
    turn: 1, step: 2,
    message: {
      id: 'exact-4096', role: 'tool', toolCallId: 'exact-4096',
      content: [{ type: 'text', text: e4094 + '😀' }],
      source: { kind: 'tool', callId: 'exact-4096' },
    },
  }),
  event('tool/call', 206, { turn: 2, step: 1, callId: 'long-call', name: 'long', arguments: f600 }),
  event('tool/result', 207, {
    turn: 2, step: 1,
    message: {
      id: 'long-result', role: 'tool', toolCallId: 'long-call',
      content: [{ type: 'text', text: g5000 }],
      source: { kind: 'tool', callId: 'long-call' },
    },
  }),
  event('tool/result', 208, {
    turn: 2, step: 2,
    message: {
      id: 'joined-result', role: 'tool', toolCallId: 'joined-call',
      content: [{ type: 'text', text: 'x'.repeat(4095) }, { type: 'text', text: 'y'.repeat(20) }],
      source: { kind: 'tool', callId: 'joined-call' },
    },
  }),
  event('user/message', 209, {
    id: 'long-user', role: 'user',
    content: [{ type: 'text', text: h5000 }],
    source: { kind: 'user' },
  }),
  event('assistant/message', 210, {
    turn: 3, step: 1,
    message: {
      id: 'long-assistant', role: 'assistant',
      content: [{ type: 'text', text: i5000 }],
      source: { kind: 'model' },
    },
  }),
]

export const surrogateCompact = [
  {
    seq: 201, time: 2010, type: 'assistant/message', turn: 1, step: 1, role: 'assistant', id: 'surrogate-assistant',
    toolCalls: [{ id: 'surrogate-call', name: 'write', arguments: a511, argumentsTruncated: true }],
  },
  {
    seq: 202, time: 2020, type: 'tool/call', turn: 1, step: 1,
    callId: 'exact-512', name: 'exact', arguments: b510 + '😀',
  },
  {
    seq: 203, time: 2030, type: 'tool/call', turn: 1, step: 1,
    callId: 'plain-512', name: 'plain', arguments: c512,
  },
  {
    seq: 204, time: 2040, type: 'tool/result', turn: 1, step: 1, role: 'tool', id: 'surrogate-result',
    toolCallId: 'surrogate-call', text: d4095, textTruncated: true,
  },
  {
    seq: 205, time: 2050, type: 'tool/result', turn: 1, step: 2, role: 'tool', id: 'exact-4096',
    toolCallId: 'exact-4096', text: e4094 + '😀',
  },
  {
    seq: 206, time: 2060, type: 'tool/call', turn: 2, step: 1,
    callId: 'long-call', name: 'long', arguments: 'f'.repeat(512), argumentsTruncated: true,
  },
  {
    seq: 207, time: 2070, type: 'tool/result', turn: 2, step: 1, role: 'tool', id: 'long-result',
    toolCallId: 'long-call', text: 'g'.repeat(4096), textTruncated: true,
  },
  {
    seq: 208, time: 2080, type: 'tool/result', turn: 2, step: 2, role: 'tool', id: 'joined-result',
    toolCallId: 'joined-call', text: 'x'.repeat(4095) + '\n', textTruncated: true,
  },
  {
    seq: 209, time: 2090, type: 'user/message', role: 'user', id: 'long-user',
    sourceKind: 'user', text: h5000,
  },
  {
    seq: 210, time: 2100, type: 'assistant/message', turn: 3, step: 1, role: 'assistant', id: 'long-assistant',
    text: i5000,
  },
]

export const compactFixtures = {
  canonical: { records: canonicalRecords, compact: canonicalCompact },
  malformed: { records: malformedRecords, compact: malformedCompact },
  surrogate: { records: surrogateRecords, compact: surrogateCompact },
}

export const waitState = {
  active: true,
  running: true,
  queue: [],
  cursor: 12,
  pendingInput: [],
}
