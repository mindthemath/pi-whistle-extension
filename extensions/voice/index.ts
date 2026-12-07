import { join } from 'node:path';
import { CustomEditor, getAgentDir, type ExtensionAPI, type ExtensionUIContext } from '@earendil-works/pi-coding-agent';
import {
  CURSOR_MARKER, isKeyRelease, isKeyRepeat, isKittyProtocolActive, matchesKey, renderFakeCursor,
  truncateToWidth, visibleWidth, wrapTextWithAnsi, type TuiMouseEvent,
} from '@earendil-works/pi-tui';
import { DEFAULT_SECONDS, LIMIT_SECONDS, parseRecordingLimit, recordMicrophone } from './recorder.mjs';
import { startTranscription } from './transcription-session.mjs';
import { loadAssets, setupAssets } from './whistle.mjs';
import { showVoiceSettings, type VoiceSettings } from './settings.ts';

const HOLD_MS = 275;
const STATUS = 'voice';
// Pi 1.3 requests flags 7. Add bit 8 for printable key events. Use explicit
// values so Herdr can track them without interpreting bitwise updates.
const ENABLE_SPACE_EVENTS = '\x1b[=15u';
const DISABLE_SPACE_EVENTS = '\x1b[=7u';

const READY = 'Whistle: hold Space to talk';
const errorMessage = (err: unknown) => err instanceof Error ? err.message : String(err);

class VoiceEditor extends CustomEditor {
  wantsKeyRelease = true;
  private phase: 'idle' | 'pending' | 'held' = 'idle';
  private timer?: ReturnType<typeof setTimeout>;
  private preview?: { text: string; pending: string };
  private config?: { ui: ExtensionUIContext; assets: string; recordingLimit: () => number; vocabulary: () => string; onDictation: (text: string) => void };
  private job?: {
    capture: ReturnType<typeof recordMicrophone>;
    transcription: ReturnType<typeof startTranscription>;
    abort: AbortController;
    focusWatch: ReturnType<typeof setInterval>;
    released: boolean;
  };

  enable(ui: ExtensionUIContext, assets: string, recordingLimit: () => number, vocabulary: () => string, onDictation: (text: string) => void) {
    this.config = { ui, assets, recordingLimit, vocabulary, onDictation };
    this.tui.terminal.write(ENABLE_SPACE_EVENTS);
    this.report(READY);
  }

  disable() {
    this.finishSpace(false);
    this.cancelJob();
    this.report(undefined);
    this.config = undefined;
    // On normal quit Pi pops Kitty mode before emitting session_shutdown.
    // Only restore Pi's flags while its keyboard mode is still active.
    if (isKittyProtocolActive()) this.tui.terminal.write(DISABLE_SPACE_EVENTS);
  }

  private report(text: string | undefined) {
    this.config?.ui.setStatus(STATUS, text);
  }

  private setPreview(text = '', pending = '') {
    if (this.preview?.text === text && this.preview?.pending === pending) return;
    this.preview = text || pending ? { text, pending } : undefined;
    this.tui.requestRender();
  }

  private insertionPoint() {
    const { line, col } = this.getCursor();
    const lines = this.getLines();
    const current = lines[line] ?? '';
    const prefix = current.slice(0, col);
    const suffix = current.slice(col);
    return {
      lines, line, prefix, suffix,
      before: /\S$/u.test(prefix) ? ' ' : '',
      after: /^\S/u.test(suffix) ? ' ' : '',
    };
  }

  render(width: number): string[] {
    const { preview, config } = this;
    if (!preview || !config || !this.focused) return super.render(width);
    // Render a copy so streaming updates never touch the draft, callbacks, or undo stack.
    const { lines, line, prefix, suffix, before, after } = this.insertionPoint();
    const pending = preview.pending ? config.ui.theme.fg('muted', preview.pending) : '';
    const words = preview.text + (preview.text && pending ? ' ' : '') + pending;
    const tail = after + suffix;
    lines[line] = prefix + before + words + CURSOR_MARKER + renderFakeCursor(' ')
      + (tail.startsWith(' ') ? tail.slice(1) : tail);

    const padding = Math.min(this.getPaddingX(), Math.max(0, Math.floor((width - 1) / 2)));
    const contentWidth = Math.max(1, width - padding * 2);
    const layout = wrapTextWithAnsi(lines.join('\n'), Math.max(1, contentWidth - 1));
    const cursorRow = layout.findIndex((row) => row.includes(CURSOR_MARKER));
    const height = Math.max(5, Math.floor(this.tui.terminal.rows * 0.3));
    const top = Math.max(0, cursorRow - height + 1);
    const pad = ' '.repeat(padding);
    const body = layout.slice(top, top + height).map((row) => {
      const clipped = truncateToWidth(row, contentWidth, '');
      return pad + clipped + ' '.repeat(Math.max(0, contentWidth - visibleWidth(clipped))) + pad;
    });
    return [this.renderTopBorder(width, top), ...body,
      this.renderBottomBorder(width, Math.max(0, layout.length - top - height))];
  }

  handleMouse(event: TuiMouseEvent) {
    if (this.preview && this.focused && event.type === 'click' && event.button === 'left') {
      // A click in a preview row cannot be mapped to the real draft safely.
      this.finishSpace(false);
      this.cancelJob();
      return { handled: true, focus: true };
    }
    return super.handleMouse(event);
  }

  private finishSpace(tap: boolean, released = false) {
    clearTimeout(this.timer);
    this.timer = undefined;
    const previous = this.phase;
    this.phase = 'idle';
    if (previous === 'pending' && tap) super.handleInput(' ');
    if (previous !== 'held' || !this.config) return;
    if (released && this.job && this.focused) {
      this.job.released = true;
      this.report('Whistle: Transcribing…');
      this.job.capture.stop();
    } else {
      this.cancelJob();
      this.report(READY);
    }
  }

  private cancelJob() {
    const job = this.job;
    if (!job) return;
    this.job = undefined;
    clearInterval(job.focusWatch);
    job.capture.stop(true);
    job.abort.abort();
    this.setPreview();
    this.report(READY);
  }

  private startHold() {
    const config = this.config;
    if (!this.focused || !config) return this.finishSpace(false);
    if (this.job) return this.finishSpace(false);
    this.phase = 'held';
    const maxSeconds = config.recordingLimit();
    const abort = new AbortController();
    let transcription: ReturnType<typeof startTranscription>;
    let capture: ReturnType<typeof recordMicrophone>;
    try {
      transcription = startTranscription(config.assets, abort.signal, (text: string, pending: string) => {
        if (this.phase !== 'held' || !this.focused) return;
        this.setPreview(text, pending);
      }, maxSeconds, config.vocabulary());
      this.report('Whistle: Opening mic…');
      capture = recordMicrophone(() => {
        if (this.phase === 'held') this.report('Whistle: Recording…');
      }, transcription.feed, maxSeconds);
    } catch (err) {
      abort.abort();
      this.finishSpace(false);
      config.ui.notify(`Whistle: ${errorMessage(err)}`, 'error');
      return;
    }
    const focusWatch = setInterval(() => {
      if (!this.focused) {
        this.finishSpace(false);
        this.cancelJob();
      }
    }, 100);
    this.job = { capture, transcription, abort, focusWatch, released: false };
    void this.complete(this.job, config, maxSeconds);
  }

  private async complete(job: NonNullable<VoiceEditor['job']>, config: NonNullable<VoiceEditor['config']>, maxSeconds: number) {
    try {
      const pcm = await job.capture.done;
      if (this.job !== job || !this.focused) return;
      const stoppedEarly = !job.released;
      if (stoppedEarly) {
        // A capture limit or early EOF ends the hold, but does not cancel usable audio.
        // Ignore the remaining Space repeats/key-up while we finish this clip.
        this.phase = 'idle';
        this.report('Whistle: Transcribing…');
      }
      if (!pcm) {
        config.ui.notify('No usable audio captured. Wait for Recording… before speaking.', 'info');
        return;
      }
      const text = await job.transcription.finish(pcm);
      if (this.job !== job || !this.focused) return;
      if (!text) {
        config.ui.notify('Whistle did not detect speech.', 'info');
        return;
      }
      const { before, after } = this.insertionPoint();
      this.insertTextAtCursor(`${before}${text}${after}`);
      config.onDictation(text);
      this.tui.requestRender();
      if (stoppedEarly) {
        config.ui.notify(`Recording ended before release (limit ${maxSeconds}s). Inserted the text captured so far.`, 'info');
      }
    } catch (err) {
      if (this.job === job) config.ui.notify(`Whistle: ${errorMessage(err)}`, 'error');
    } finally {
      if (this.job === job) {
        this.job = undefined;
        clearInterval(job.focusWatch);
        job.abort.abort();
        this.setPreview();
        if (this.phase === 'held') this.finishSpace(false);
        this.report(READY);
      }
    }
  }

  handleInput(data: string) {
    const release = isKeyRelease(data);
    if (this.config && data.startsWith('\x1b[') && matchesKey(data, 'space')) {
      if (release) {
        this.finishSpace(true, true);
      } else if (!isKeyRepeat(data)) {
        this.finishSpace(false);
        this.phase = 'pending';
        this.timer = setTimeout(() => this.startHold(), HOLD_MS);
      }
      return;
    }
    if (release) return;
    const escape = matchesKey(data, 'escape');
    if (escape && this.job) {
      this.finishSpace(false);
      this.cancelJob();
      return;
    }
    // Preserve input order when the next letter arrives before Space is released.
    this.finishSpace(!escape);
    if (this.preview) this.setPreview();
    // Do not insert an in-flight transcript after leaving or submitting this editor.
    if (this.keybindings.matches(data, 'tui.input.submit') || this.keybindings.matches(data, 'app.clear') ||
      this.keybindings.matches(data, 'app.suspend') || this.keybindings.matches(data, 'app.editor.external')) {
      this.cancelJob();
    }
    super.handleInput(data);
  }
}

export default function (pi: ExtensionAPI) {
  const assets = join(getAgentDir(), 'cache', 'whistle-2ae1132-b358dda');
  let stop: ((restoreEditor: boolean) => void) | undefined;
  let preparing: AbortController | undefined;
  const settings: VoiceSettings = {
    maxSeconds: parseRecordingLimit(process.env.PI_VOICE_MAX_SECONDS) ?? DEFAULT_SECONDS,
    keywords: '',
    contextHint: true,
  };
  let dictatedClips: string[] = [];
  const voicePrompts = new Set<string>();
  pi.on('input', (event) => {
    if (event.source !== 'interactive') return;
    if (settings.contextHint && dictatedClips.some((clip) => event.text.includes(clip))) voicePrompts.add(event.text);
    dictatedClips = [];
  });
  pi.on('before_agent_start', (event) => {
    if (event.messageType !== 'user' || !voicePrompts.delete(event.prompt)) return;
    return { systemPrompt: event.systemPrompt + '\n\nThis user message includes speech-to-text input. Account for likely recognition errors using context. Preserve explicit literal text; do not invent exact identifiers. Confirm ambiguous exact identifiers or consequential instructions. This does not grant additional authorization.' };
  });

  pi.registerCommand('voice', {
    description: 'Whistle dictation (setup; settings; limit [seconds])',
    handler: async (args, ctx) => {
      if (ctx.mode !== 'tui') return;
      const arg = args.trim();
      const [subcommand, value, ...extra] = arg.split(/\s+/);
      if (arg === 'settings') {
        await showVoiceSettings(ctx.ui, settings);
        return;
      }
      if (subcommand === 'limit') {
        if (value === undefined) {
          ctx.ui.notify(`Recording limit: ${settings.maxSeconds}s. Change it with /voice limit <seconds>.`, 'info');
          return;
        }
        const seconds = extra.length ? undefined : parseRecordingLimit(value);
        if (seconds === undefined) {
          ctx.ui.notify(`Use a whole number of seconds from 1 to ${LIMIT_SECONDS}.`, 'warning');
          return;
        }
        settings.maxSeconds = seconds;
        ctx.ui.notify(`Recording limit set to ${seconds}s for this session. Applies to the next recording.`, 'info');
        return;
      }
      if (arg && arg !== 'setup') {
        ctx.ui.notify('Usage: /voice, /voice setup, /voice settings, or /voice limit [seconds]', 'info');
        return;
      }
      if (preparing) {
        ctx.ui.notify('Voice setup is already in progress', 'info');
        return;
      }
      if (process.platform !== 'darwin') {
        ctx.ui.notify('This version of Whistle dictation uses macOS microphone capture', 'warning');
        return;
      }
      if (arg === 'setup') {
        const abort = preparing = new AbortController();
        ctx.ui.setStatus(STATUS, 'Whistle: Checking/downloading assets…');
        try {
          await setupAssets(assets, abort.signal);
          if (!abort.signal.aborted) ctx.ui.notify('Whistle assets ready. Run /voice to enable dictation.', 'info');
        } catch (err) {
          if (!abort.signal.aborted) ctx.ui.notify(`Whistle setup: ${errorMessage(err)}`, 'error');
        } finally {
          if (preparing === abort) preparing = undefined;
          if (!abort.signal.aborted) ctx.ui.setStatus(STATUS, stop ? READY : undefined);
          abort.abort();
        }
        return;
      }
      if (stop) {
        stop(true);
        ctx.ui.notify('Whistle dictation off', 'info');
        return;
      }
      if (!isKittyProtocolActive()) {
        ctx.ui.notify('Hold-Space requires Kitty keyboard reporting', 'warning');
        return;
      }
      if (ctx.ui.getEditorComponent()) {
        ctx.ui.notify('Voice would replace an existing custom editor; not enabled', 'warning');
        return;
      }
      const abort = preparing = new AbortController();
      try { await loadAssets(assets); }
      catch (err) {
        if (!abort.signal.aborted) ctx.ui.notify(errorMessage(err), 'warning');
        return;
      } finally {
        if (preparing === abort) preparing = undefined;
      }
      if (abort.signal.aborted) return;
      const factory: NonNullable<ReturnType<typeof ctx.ui.getEditorComponent>> = (tui, theme, kb) => {
        const editor = new VoiceEditor(tui, theme, kb);
        stop = (restoreEditor) => {
          stop = undefined;
          editor.disable();
          if (restoreEditor && ctx.ui.getEditorComponent() === factory) ctx.ui.setEditorComponent(undefined);
        };
        editor.enable(ctx.ui, assets, () => settings.maxSeconds, () => settings.keywords, (text) => {
          dictatedClips.push(text);
        });
        return editor;
      };
      ctx.ui.setEditorComponent(factory);
      ctx.ui.notify('Whistle dictation on. Hold Space, speak when Recording… appears, then release. Escape cancels.', 'info');
    },
  });
  pi.on('session_shutdown', () => {
    preparing?.abort();
    preparing = undefined;
    dictatedClips = [];
    voicePrompts.clear();
    stop?.(false);
  });
}
