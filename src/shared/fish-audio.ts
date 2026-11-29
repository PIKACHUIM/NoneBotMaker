/** Fish Audio TTS model ids accepted by the `model` request header. */
export const FISH_AUDIO_MODELS = ['s1', 's2-pro', 's2.1-pro', 's2.1-pro-free', 'drama-3', 's3-pro'] as const;

/** True for the official Fish Audio API hosts such as api.fish.audio. */
export function isFishAudioHost(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === 'fish.audio' || host.endsWith('.fish.audio');
  } catch {
    return false;
  }
}

export function isFishAudioModel(model: string): boolean {
  return (FISH_AUDIO_MODELS as readonly string[]).includes(model.trim().toLowerCase());
}
