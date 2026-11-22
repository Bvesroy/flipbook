/* ============================================================================
   Settings descriptors: voice and dictation.

   Flipbook records no audio itself; it uses the macOS dictation key or the
   Speech framework through the journal's text field. The settings below are the
   ones that field actually honours (language, punctuation, autosave of the
   transcript, whether dictation may start on its own). Anything the platform
   does not expose is registered unavailable rather than faked.
   ========================================================================== */

const voiceDescriptors = [
  {
    id: 'voice.dictation.enabled',
    category: 'voice',
    group: 'Dictation',
    name: 'Dictation in the journal',
    description: 'Show the microphone in the journal and accept dictated text.',
    type: 'boolean',
    default: true,
    keywords: ['dictation', 'voice', 'microphone', 'speech', 'transcribe'],
    apply: 'apply-voice',
    owner: 'agent3',
    unavailable: { reason: "Dictation and speech playback are not implemented in this build, so there is nothing for these values to control." }
  },
  {
    id: 'voice.dictation.language',
    category: 'voice',
    group: 'Dictation',
    name: 'Language',
    description: 'The language the dictation service listens for.',
    type: 'enum',
    options: [
      { value: 'system', label: 'Match this Mac' },
      { value: 'en-US', label: 'English (US)' },
      { value: 'en-GB', label: 'English (UK)' },
      { value: 'de-DE', label: 'German' },
      { value: 'fr-FR', label: 'French' },
      { value: 'es-ES', label: 'Spanish' },
      { value: 'it-IT', label: 'Italian' },
      { value: 'pt-PT', label: 'Portuguese' },
      { value: 'nl-NL', label: 'Dutch' },
      { value: 'pl-PL', label: 'Polish' }
    ],
    default: 'system',
    keywords: ['language', 'locale', 'accent', 'speech language'],
    apply: 'apply-voice',
    owner: 'agent3',
    unavailable: { reason: "Dictation and speech playback are not implemented in this build, so there is nothing for these values to control." }
  },
  {
    id: 'voice.dictation.punctuation',
    category: 'voice',
    group: 'Dictation',
    name: 'Automatic punctuation',
    description: 'Let the dictation service insert full stops and commas.',
    type: 'boolean',
    default: true,
    keywords: ['punctuation', 'comma', 'full stop', 'sentence'],
    apply: 'apply-voice',
    owner: 'agent3',
    unavailable: { reason: "Dictation and speech playback are not implemented in this build, so there is nothing for these values to control." }
  },
  {
    id: 'voice.dictation.profanity',
    category: 'voice',
    group: 'Dictation',
    name: 'Include strong language',
    description: 'Write what was said instead of a censored version. Journal text only.',
    type: 'boolean',
    default: true,
    keywords: ['profanity', 'filter', 'censoring', 'strong language'],
    apply: 'apply-voice',
    owner: 'agent3',
    unavailable: { reason: "Dictation and speech playback are not implemented in this build, so there is nothing for these values to control." }
  },
  {
    id: 'voice.dictation.continueOnPause',
    category: 'voice',
    group: 'Dictation',
    name: 'Keep listening through pauses',
    description: 'Do not stop dictation when you stop talking for a moment.',
    type: 'boolean',
    default: false,
    keywords: ['pause', 'timeout', 'listening', 'continuous'],
    apply: 'apply-voice',
    owner: 'agent3',
    unavailable: { reason: "Dictation and speech playback are not implemented in this build, so there is nothing for these values to control." }
  },
  {
    id: 'voice.dictation.destination',
    category: 'voice',
    group: 'Dictation',
    name: 'Transcript goes to',
    description: 'Where dictated text is written.',
    type: 'enum',
    options: [
      { value: 'cursor', label: 'The cursor' },
      { value: 'entry', label: 'The end of the entry' },
      { value: 'note', label: 'A new note' }
    ],
    default: 'cursor',
    keywords: ['destination', 'insert', 'cursor', 'note', 'transcript'],
    apply: 'apply-voice',
    owner: 'agent3',
    unavailable: { reason: "Dictation and speech playback are not implemented in this build, so there is nothing for these values to control." }
  },
  {
    id: 'voice.readAloud.voice',
    category: 'voice',
    group: 'Read aloud',
    name: 'Reading voice',
    description: 'The system voice Flipbook uses to read a page aloud.',
    type: 'string',
    default: 'system',
    keywords: ['read aloud', 'speech synthesis', 'tts', 'voice'],
    apply: 'apply-voice',
    owner: 'agent3',
    unavailable: { reason: "Dictation and speech playback are not implemented in this build, so there is nothing for these values to control." }
  },
  {
    id: 'voice.readAloud.rate',
    category: 'voice',
    group: 'Read aloud',
    name: 'Reading speed',
    description: 'How fast a page is read aloud.',
    type: 'number',
    range: { min: 0.5, max: 2.5, step: 0.1 },
    default: 1,
    keywords: ['speed', 'rate', 'reading aloud', 'tts'],
    apply: 'apply-voice',
    owner: 'agent3',
    unavailable: { reason: "Dictation and speech playback are not implemented in this build, so there is nothing for these values to control." }
  },
  {
    id: 'voice.readAloud.highlight',
    category: 'voice',
    group: 'Read aloud',
    name: 'Highlight the sentence being read',
    description: 'Follow the spoken text on the page as it is read.',
    type: 'boolean',
    default: true,
    keywords: ['highlight', 'follow', 'spoken', 'sentence'],
    apply: 'apply-voice',
    owner: 'agent3',
    unavailable: { reason: "Dictation and speech playback are not implemented in this build, so there is nothing for these values to control." }
  },
  {
    id: 'voice.transcription.audioRetention',
    category: 'voice',
    group: 'Privacy',
    name: 'Keep audio recordings',
    description: 'Store the audio behind a dictation session. Off keeps only the text.',
    type: 'boolean',
    default: false,
    keywords: ['audio', 'recording', 'retention', 'privacy', 'storage'],
    apply: 'apply-voice',
    exportable: true,
    owner: 'agent3',
    unavailable: { reason: "Dictation and speech playback are not implemented in this build, so there is nothing for these values to control." }
  }
];

module.exports = { voiceDescriptors };
