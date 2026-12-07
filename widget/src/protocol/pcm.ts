/** PCM samples as little-endian bytes in base64, the encoding audio messages use. */
export function encodePcm(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.length * 2);
  const view = new DataView(bytes.buffer);
  pcm.forEach((sample, index) => {
    view.setInt16(index * 2, sample, true);
  });
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function decodePcm(data: string): Int16Array {
  const binary = atob(data);
  const view = new DataView(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) {
    view.setUint8(index, binary.charCodeAt(index));
  }
  const samples = new Int16Array(binary.length / 2);
  for (let index = 0; index < samples.length; index++) {
    samples[index] = view.getInt16(index * 2, true);
  }
  return samples;
}
