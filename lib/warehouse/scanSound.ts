let audio: AudioContext | undefined;
let nextToneAt = 0;

export function prepareScanSound() {
  try {
    const Audio = window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Audio) return;
    if (!audio || audio.state === "closed") {
      audio = new Audio();
      nextToneAt = 0;
    }
    // Safari needs the context resumed from the tap that opens the scanner.
    if (audio.state !== "running") void audio.resume().catch(() => {});
  } catch {
    // Sound is optional; scanning still works on browsers without Web Audio.
  }
}

export function playScanSound() {
  if (!audio || audio.state !== "running" || document.hidden) return;
  try {
    // Keep each acknowledgement distinct if several saves arrive together.
    const start = Math.max(audio.currentTime, nextToneAt);
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.type = "sine";
    tone.frequency.value = 1050;
    volume.gain.setValueAtTime(0.001, start);
    volume.gain.exponentialRampToValueAtTime(0.36, start + 0.006);
    volume.gain.exponentialRampToValueAtTime(0.001, start + 0.09);
    tone.connect(volume).connect(audio.destination);
    tone.onended = () => {
      tone.disconnect();
      volume.disconnect();
    };
    tone.start(start);
    tone.stop(start + 0.09);
    nextToneAt = start + 0.13;
  } catch {
    // An interrupted audio output must not affect a saved count.
  }
}
