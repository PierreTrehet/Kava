import { effectiveVolume } from './audioLevels.ts';

type Output = {
  context: AudioContext;
  source: MediaElementAudioSourceNode;
  stage: GainNode;
  limiter: WaveShaperNode;
};
const outputs = new WeakMap<HTMLMediaElement, Output>();
const refused = new WeakSet<HTMLMediaElement>();

// Unity in the middle of the curve. Clamp only the very highest transients.
const ceiling = Float32Array.from({ length: 4097 }, (_, i) =>
  Math.max(-0.98, Math.min(0.98, i / 2048 - 1))
);

function outputFor(element: HTMLMediaElement, create: () => AudioContext) {
  if (refused.has(element)) return;
  let context: AudioContext | undefined;
  try {
    context = create();
    if (context.state !== 'running')
      throw new Error('AudioContext unavailable');
    const stage = context.createGain();
    const limiter = context.createWaveShaper();
    stage.connect(limiter);
    limiter.connect(context.destination);
    // Routing becomes permanent for this HTML element. Connect only after the other nodes exist.
    const source = context.createMediaElementSource(element);
    source.connect(stage);
    const output = { context, source, stage, limiter };
    outputs.set(element, output);
    return output;
  } catch {
    refused.add(element);
    void context?.close().catch(() => undefined);
  }
}

/** Local media with a positive correction may need headroom beyond the HTML volume slider. */
export function setOutput(
  element: HTMLMediaElement,
  user: number,
  db: number,
  envelope = 1,
  create: () => AudioContext = () => new AudioContext()
) {
  const output =
    outputs.get(element) ?? (db > 0 ? outputFor(element, create) : undefined);
  if (!output) {
    element.volume = effectiveVolume(user, db, envelope);
    return;
  }
  const { context, stage, limiter } = output;
  if (context.state === 'suspended' && !element.paused)
    void context.resume().catch(() => undefined);
  if ((limiter.curve !== null) !== db > 0)
    limiter.curve = db > 0 ? ceiling : null;
  stage.gain.value = 10 ** (db / 20) * envelope;
  element.volume = user;
}

export function disposeOutput(element: HTMLMediaElement) {
  const output = outputs.get(element);
  if (output) {
    output.source.disconnect();
    void output.context.close().catch(() => undefined);
    outputs.delete(element);
  }
  refused.delete(element);
}
