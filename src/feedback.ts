let audio: AudioContext | null = null;

/** Safari pozwala włączyć dźwięk tylko w reakcji na dotknięcie. */
export function unlockSound(): void {
  try {
    audio ??= new AudioContext();
    if (audio.state !== 'running') void audio.resume();
  } catch {
    audio = null;
  }
}

function tone(frequency: number, start: number, length: number): void {
  if (!audio || audio.state !== 'running') return;
  const at = audio.currentTime + start;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(0.25, at + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start(at);
  oscillator.stop(at + length);
}

export function signalCaptured(sound: boolean): void {
  navigator.vibrate?.(40);
  if (sound) tone(1320, 0, 0.09);
}

export function signalFailed(sound: boolean): void {
  navigator.vibrate?.([60, 60, 60]);
  if (sound) tone(300, 0, 0.16), tone(240, 0.18, 0.2);
}
