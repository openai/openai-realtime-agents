// Apply preferred codec on a peer connection's audio transceivers. Safe to call multiple times.
export function applyCodecPreferences(pc: RTCPeerConnection, codec: string): void {
  try {
    const mimeType = `audio/${codec.toLowerCase()}`;
    const pref = RTCRtpSender.getCapabilities?.('audio')?.codecs.find(
      (candidate) => candidate.mimeType.toLowerCase() === mimeType,
    );
    if (!pref) return;

    for (const transceiver of pc.getTransceivers()) {
      if (transceiver.sender?.track?.kind === 'audio') transceiver.setCodecPreferences([pref]);
    }
  } catch (err) {
    console.error('[codecUtils] applyCodecPreferences error', err);
  }
}
