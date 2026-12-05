import type { ExtensionUIContext } from '@earendil-works/pi-coding-agent';
import { LIMIT_SECONDS, parseRecordingLimit } from './recorder.mjs';

export interface VoiceSettings {
  maxSeconds: number;
  keywords: string;
  contextHint: boolean;
}

export async function showVoiceSettings(ui: ExtensionUIContext, settings: VoiceSettings) {
  for (;;) {
    const limit = `Recording limit: ${settings.maxSeconds}s`;
    const vocabulary = `Vocabulary hints: ${settings.keywords ? settings.keywords.split('\n').length + ' phrases' : 'none'}`;
    const context = `Transcription context: ${settings.contextHint ? 'on' : 'off'}`;
    const choice = await ui.select('Whistle settings · this extension session', [limit, vocabulary, context, 'Done']);
    if (!choice || choice === 'Done') return;
    if (choice === limit) {
      const value = await ui.input(`Recording limit (1–${LIMIT_SECONDS} seconds)`, String(settings.maxSeconds));
      if (value === undefined) continue;
      const seconds = parseRecordingLimit(value.trim());
      if (seconds === undefined) ui.notify(`Use a whole number from 1 to ${LIMIT_SECONDS}.`, 'warning');
      else settings.maxSeconds = seconds;
    } else if (choice === vocabulary) {
      const value = await ui.editor('Vocabulary hints · one word or phrase per line; empty clears', settings.keywords);
      if (value === undefined) continue;
      const keywords = [...new Set(value.split('\n').map((line) => line.replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ').trim()).filter(Boolean))];
      if (keywords.length > 100 || Buffer.byteLength(keywords.join('\n')) > 4096) {
        ui.notify('Use at most 100 phrases and 4 KB of vocabulary hints.', 'warning');
      } else settings.keywords = keywords.join('\n');
    } else if (choice === context) settings.contextHint = !settings.contextHint;
  }
}
