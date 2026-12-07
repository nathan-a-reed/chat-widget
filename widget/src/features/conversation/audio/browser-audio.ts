import { MicrophoneError, type AudioIO } from './audio-io.ts';
import captureWorkletUrl from './capture-worklet.js?url';
import playbackWorkletUrl from './playback-worklet.js?url';

/**
 * Microphone capture and agent playback through AudioWorklets: capture downsamples to 16 kHz,
 * playback resamples 24 kHz agent speech to the context's rate.
 */
export function createBrowserAudio(): AudioIO {
  // Created before any await, while the click that started the conversation is still running.
  const context = new AudioContext();
  let stream: MediaStream | undefined;
  let playback: AudioWorkletNode | undefined;
  let closed = false;

  return {
    async open(onCapture) {
      await context.resume();
      stream = await requestMicrophone();
      if (closed) {
        stopTracks(stream);
        return;
      }
      await Promise.all([
        context.audioWorklet.addModule(captureWorkletUrl),
        context.audioWorklet.addModule(playbackWorkletUrl),
      ]);

      const capture = new AudioWorkletNode(context, 'capture-processor');
      capture.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer }>) => {
        onCapture(new Int16Array(event.data.pcm));
      };
      context.createMediaStreamSource(stream).connect(capture);
      // Safari only renders nodes that reach the destination, so capture feeds a muted gain.
      const mute = context.createGain();
      mute.gain.value = 0;
      capture.connect(mute).connect(context.destination);

      playback = new AudioWorkletNode(context, 'playback-processor', {
        outputChannelCount: [1],
      });
      playback.connect(context.destination);
    },
    play(pcm) {
      const buffer = pcm.slice().buffer;
      playback?.port.postMessage({ type: 'pcm', pcm: buffer }, [buffer]);
    },
    flush() {
      playback?.port.postMessage({ type: 'flush' });
    },
    close() {
      closed = true;
      if (stream) {
        stopTracks(stream);
      }
      void context.close();
    },
  };
}

async function requestMicrophone(): Promise<MediaStream> {
  // mediaDevices is missing outside secure contexts.
  if (!('mediaDevices' in navigator)) {
    throw new MicrophoneError('unavailable');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (error) {
    if (error instanceof DOMException) {
      const denied = error.name === 'NotAllowedError' || error.name === 'SecurityError';
      throw new MicrophoneError(denied ? 'denied' : 'unavailable', { cause: error });
    }
    throw error;
  }
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}
