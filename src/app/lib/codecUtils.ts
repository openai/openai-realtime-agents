// Apply preferred codec on a peer connection's audio transceivers. Safe to call multiple times.
export function applyCodecPreferences(pc: RTCPeerConnection, codec: string): void {
  try {
    const caps = (RTCRtpSender as any).getCapabilities?.('audio');
    if (!caps) return;

    const pref = caps.codecs.find(
      (c: any) => c.mimeType.toLowerCase() === `audio/${codec.toLowerCase()}`,
    );
    if (!pref) return;

    for (const transceiver of pc.getTransceivers()) {
      if (transceiver.sender?.track?.kind === 'audio') transceiver.setCodecPreferences([pref]);
    }
  } catch (err) {
    console.error('[codecUtils] applyCodecPreferences error', err);
  }
}
