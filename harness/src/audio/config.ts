import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../paths.ts';

/**
 * Aivis TTS generation config (harness/config/audio.json). The defaults below are the contract values
 * decided 2026-12-03; the JSON file may only override the engine URL, the voice table, the bed source
 * and the engine start command. The engine itself stays an external dependency (HTTP API only): the
 * optional engine_start_cmd is how THIS host launches that external runtime when the post-publish
 * audio follow-up finds it down (the follow-up stops it again afterwards iff it started it).
 */
export interface AudioVoice { style_id: number }
export interface AudioConfig {
  engine_url: string;
  engine_start_cmd: string | null;
  default_voice: string;
  voices: Record<string, AudioVoice>;
  pause_sec: number;
  bitrate_kbps: number;
  target_lufs: number;
  true_peak_max_dbtp: number;
  bed_target_lufs: number;
  bed_source_url: string;
}

export const AUDIO_CONFIG_FILE = path.join(paths.root, 'harness', 'config', 'audio.json');

export const DEFAULT_AUDIO_CONFIG: AudioConfig = {
  engine_url: 'http://127.0.0.1:10102',
  engine_start_cmd: null,
  default_voice: 'kokuren_3rd',
  voices: { kokuren_3rd: { style_id: 1069147200 } },
  pause_sec: 0.5,
  bitrate_kbps: 24,
  target_lufs: -16,
  true_peak_max_dbtp: -1,
  bed_target_lufs: -31,
  bed_source_url: 'https://raw.githubusercontent.com/kokuren333/BiimSlideMaker/main/(Glass%20Weather).mp3',
};

export function loadAudioConfig(file = AUDIO_CONFIG_FILE): AudioConfig {
  let raw: Partial<AudioConfig> = {};
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<AudioConfig>; } catch { /* defaults */ }
  const cfg: AudioConfig = {
    ...DEFAULT_AUDIO_CONFIG,
    ...raw,
    voices: { ...DEFAULT_AUDIO_CONFIG.voices, ...(raw.voices ?? {}) },
  };
  if (cfg.engine_start_cmd !== null && typeof cfg.engine_start_cmd !== 'string') throw new Error('audio config: engine_start_cmd must be a string or null');
  if (!Number.isInteger(cfg.bitrate_kbps) || cfg.bitrate_kbps <= 0) throw new Error(`audio config: invalid bitrate_kbps ${cfg.bitrate_kbps}`);
  if (!cfg.voices[cfg.default_voice]) throw new Error(`audio config: default voice ${cfg.default_voice} is not in voices`);
  for (const [name, v] of Object.entries(cfg.voices)) {
    if (!Number.isInteger(v?.style_id) || v.style_id < 0) throw new Error(`audio config: voice ${name} has no valid style_id`);
  }
  return cfg;
}
