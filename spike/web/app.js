// Spike page: one conversation per click. See ../README.md for the protocol and how to run it.
const VOICE_RMS_THRESHOLD = 0.02; // same threshold as the agent's latency probe

const elements = {
  model: document.getElementById('model'),
  voice: document.getElementById('voice'),
  audioMode: document.getElementById('audio-mode'),
  start: document.getElementById('start'),
  end: document.getElementById('end'),
  status: document.getElementById('status'),
  latency: document.getElementById('latency'),
  transcript: document.getElementById('transcript'),
  usage: document.getElementById('usage'),
  summary: document.getElementById('summary'),
  copy: document.getElementById('copy'),
};

let conversation = null;

function setStatus(text) {
  elements.status.textContent = text;
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function seconds(value) {
  return value == null ? '' : value.toFixed(3);
}

class Conversation {
  constructor() {
    this.ws = null;
    this.context = null;
    this.stream = null;
    this.capture = null;
    this.playback = null;
    this.ready = false;
    this.binary = elements.audioMode.value === 'binary';
    this.lastVoiceAt = null;
    this.awaitingReply = false;
    this.turns = [];
    this.pendingAgentLatency = null;
    this.turnAwaitingAgent = null;
    this.turnAwaitingAudible = null;
    this.clickedAt = performance.now();
  }

  async start() {
    // iOS Safari only starts audio from a user gesture, so the context is created before any await.
    this.context = new AudioContext();
    await this.context.resume();

    setStatus('Requesting microphone…');
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });

    await this.context.audioWorklet.addModule('capture-worklet.js');
    await this.context.audioWorklet.addModule('playback-worklet.js');
    this.capture = new AudioWorkletNode(this.context, 'capture-processor');
    this.playback = new AudioWorkletNode(this.context, 'playback-processor', { outputChannelCount: [1] });
    this.playback.connect(this.context.destination);
    this.playback.port.onmessage = (event) => {
      if (event.data.type === 'started') this.onPlaybackStarted();
    };
    this.capture.port.onmessage = (event) => this.onMicFrame(event.data);
    this.context.createMediaStreamSource(this.stream).connect(this.capture);
    // Safari only renders nodes that reach the destination, so the capture node feeds a muted gain.
    const mute = this.context.createGain();
    mute.gain.value = 0;
    this.capture.connect(mute).connect(this.context.destination);

    setStatus(`Connecting (audio context at ${this.context.sampleRate} Hz)…`);
    const response = await fetch('presign', { method: 'POST' });
    if (!response.ok) throw new Error(`Presign failed: ${response.status}`);
    const { url } = await response.json();

    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onopen = () => {
      this.ws.send(
        JSON.stringify({
          type: 'start',
          audioMode: this.binary ? 'binary' : 'json',
          modelId: elements.model.value,
          voiceId: elements.voice.value.trim() || 'matthew',
        }),
      );
    };
    this.ws.onmessage = (event) => this.onMessage(event.data);
    this.ws.onerror = () => setStatus('WebSocket error. See the browser console and the agent logs.');
    this.ws.onclose = (event) => {
      setStatus(`Closed (code ${event.code}${event.reason ? `, ${event.reason}` : ''}).`);
      this.stop();
    };
  }

  onMicFrame({ pcm, rms }) {
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN) return;
    if (rms >= VOICE_RMS_THRESHOLD) {
      this.lastVoiceAt = performance.now();
      this.awaitingReply = true;
    }
    if (this.binary) this.ws.send(pcm);
    else this.ws.send(JSON.stringify({ type: 'audio', data: toBase64(pcm) }));
  }

  onMessage(data) {
    if (data instanceof ArrayBuffer) {
      this.onAgentAudio(data);
      return;
    }
    const message = JSON.parse(data);
    switch (message.type) {
      case 'ready': {
        this.ready = true;
        const connectSeconds = (performance.now() - this.clickedAt) / 1000;
        setStatus(
          `Live: ${message.modelId}, voice ${message.voiceId}. Click to ready ${connectSeconds.toFixed(2)} s ` +
            `(model setup ${message.setupSeconds} s). Ends after ${message.maxConversationSeconds} s.`,
        );
        elements.end.disabled = false;
        break;
      }
      case 'audio':
        this.onAgentAudio(fromBase64(message.data));
        break;
      case 'transcript':
        this.addTranscript(message);
        break;
      case 'interrupted':
        this.playback.port.postMessage({ type: 'flush' });
        this.addLine('system', '[interrupted]');
        break;
      case 'latency':
        this.onAgentLatency(message.agentSideSeconds);
        break;
      case 'usage':
        elements.usage.textContent = `Tokens so far: ${JSON.stringify(message.tokens)}`;
        break;
      case 'guardrail':
        this.addLine('system', `[guardrail ${message.action}, ${message.latencySeconds} s]`);
        break;
      case 'summary': {
        const { type, ...summary } = message;
        const round = (value) => (value == null ? null : Number(value.toFixed(3)));
        summary.clientLatency = this.turns.map(({ received, audible, agent }) => ({
          received: round(received),
          audible: round(audible),
          agent,
        }));
        elements.summary.textContent = JSON.stringify(summary, null, 2);
        elements.copy.disabled = false;
        break;
      }
      case 'error':
        setStatus(`Error: ${message.message}`);
        break;
      default:
        break;
    }
  }

  onAgentAudio(buffer) {
    if (this.awaitingReply && this.lastVoiceAt != null) {
      this.awaitingReply = false;
      const turn = {
        voiceAt: this.lastVoiceAt,
        received: (performance.now() - this.lastVoiceAt) / 1000,
        audible: null,
        agent: this.pendingAgentLatency,
      };
      this.pendingAgentLatency = null;
      this.turns.push(turn);
      this.turnAwaitingAudible = turn;
      if (turn.agent == null) this.turnAwaitingAgent = turn;
      this.renderLatency();
    }
    this.playback.port.postMessage({ type: 'pcm', pcm: buffer }, [buffer]);
  }

  onAgentLatency(value) {
    if (this.turnAwaitingAgent) {
      this.turnAwaitingAgent.agent = value;
      this.turnAwaitingAgent = null;
      this.renderLatency();
    } else {
      this.pendingAgentLatency = value;
    }
  }

  onPlaybackStarted() {
    const turn = this.turnAwaitingAudible;
    if (!turn) return;
    turn.audible = (performance.now() - turn.voiceAt) / 1000;
    this.turnAwaitingAudible = null;
    this.renderLatency();
  }

  renderLatency() {
    elements.latency.replaceChildren(
      ...this.turns.map((turn, index) => {
        const row = document.createElement('tr');
        for (const value of [String(index + 1), seconds(turn.received), seconds(turn.audible), seconds(turn.agent)]) {
          const cell = document.createElement('td');
          cell.textContent = value;
          row.append(cell);
        }
        return row;
      }),
    );
  }

  addTranscript({ role, stage, text }) {
    // Nova Sonic sends the assistant's text twice (speculative, then final) and the visitor's once
    // final; show each once.
    if (role === 'assistant' && stage === 'FINAL') return;
    if (role === 'user' && stage === 'SPECULATIVE') return;
    this.addLine(role, `${role === 'user' ? 'You' : 'Agent'}: ${text}`);
  }

  addLine(kind, text) {
    const item = document.createElement('li');
    item.className = kind;
    item.textContent = text;
    elements.transcript.append(item);
  }

  end() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'end' }));
      setStatus('Ending…');
    } else {
      this.stop();
    }
  }

  stop() {
    this.ready = false;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.context?.close();
    elements.start.disabled = false;
    elements.end.disabled = true;
    conversation = null;
  }
}

elements.start.addEventListener('click', async () => {
  elements.start.disabled = true;
  elements.transcript.replaceChildren();
  elements.latency.replaceChildren();
  elements.summary.textContent = '';
  elements.copy.disabled = true;
  conversation = new Conversation();
  try {
    await conversation.start();
  } catch (error) {
    setStatus(`Could not start: ${error.message}`);
    conversation?.stop();
  }
});

elements.end.addEventListener('click', () => conversation?.end());

elements.copy.addEventListener('click', async () => {
  // One line per summary, so pasted summaries form a JSON lines file for tools/report.py.
  await navigator.clipboard.writeText(JSON.stringify(JSON.parse(elements.summary.textContent)));
  elements.copy.textContent = 'Copied';
  setTimeout(() => {
    elements.copy.textContent = 'Copy summary JSON';
  }, 1500);
});
