import { useRef } from 'react';
import { closeAudioContext, convertWebMBlobToWav } from '../lib/audioUtils';

type Recording = {
  recorder: MediaRecorder;
  chunks: Blob[];
  finished: Promise<void>;
  release: () => void;
};

function useAudioDownload() {
  const activeRecordingRef = useRef<Recording | null>(null);
  const lastStartedChunksRef = useRef<Blob[]>([]);

  const stopRecording = () => {
    const active = activeRecordingRef.current;
    if (!active) return;
    try {
      if (active.recorder.state !== 'inactive') active.recorder.stop();
    } finally {
      active.release();
    }
  };

  // Only the SDK owns the microphone. Each recorder keeps its own final chunks.
  const startRecording = (remoteStream: MediaStream, microphone?: MediaStreamTrack) => {
    stopRecording();
    let context: AudioContext | undefined;
    const release = () => {
      if (context) void closeAudioContext(context);
      context = undefined;
    };
    try {
      context = new AudioContext();
      const destination = context.createMediaStreamDestination();
      context.createMediaStreamSource(remoteStream).connect(destination);
      if (microphone) {
        context.createMediaStreamSource(new MediaStream([microphone])).connect(destination);
      }
      const recorder = new MediaRecorder(destination.stream, { mimeType: 'audio/webm' });
      const chunks: Blob[] = [];
      recorder.ondataavailable = ({ data }) => {
        if (data.size > 0) chunks.push(data);
      };
      const finished = new Promise<void>((resolve) => {
        recorder.addEventListener('stop', () => resolve(), { once: true });
      });
      const recording = { recorder, chunks, finished, release };

      // Keep the previous download if the new recorder fails before starting.
      recorder.onstart = () => {
        if (activeRecordingRef.current === recording) lastStartedChunksRef.current = chunks;
      };
      recorder.onstop = () => {
        release();
        if (activeRecordingRef.current === recording) activeRecordingRef.current = null;
      };
      recorder.start();
      activeRecordingRef.current = recording;
    } catch (err) {
      release();
      console.error('Error starting audio recording:', err);
    }
  };

  const downloadRecording = async () => {
    const active = activeRecordingRef.current;
    const chunks = active?.chunks ?? lastStartedChunksRef.current;
    if (active?.recorder.state === 'recording') {
      const { recorder, finished } = active;
      const dataReady = new Promise<void>((resolve) => {
        recorder.addEventListener('dataavailable', () => resolve(), { once: true });
      });
      recorder.requestData();
      await Promise.race([dataReady, finished]);
    } else {
      // stop() enqueues one last dataavailable event before the stop event.
      await active?.finished;
    }
    if (!chunks.length) return;

    const webmBlob = new Blob(chunks, { type: 'audio/webm' });

    try {
      // Convert the WebM blob into a WAV blob.
      const wavBlob = await convertWebMBlobToWav(webmBlob);
      const url = URL.createObjectURL(wavBlob);

      // Generate a formatted datetime string (replace characters not allowed in filenames).
      const now = new Date().toISOString().replace(/[:.]/g, '-');

      // Create an invisible anchor element and trigger the download.
      const a = document.createElement('a');
      a.style.display = 'none';
      a.href = url;
      a.download = `realtime_agents_audio_${now}.wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);

      // Clean up the blob URL after a short delay.
      setTimeout(() => URL.revokeObjectURL(url), 100);
    } catch (err) {
      console.error('Error converting recording to WAV:', err);
    }
  };

  return { startRecording, stopRecording, downloadRecording };
}

export default useAudioDownload;
