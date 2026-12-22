import { useRef } from "react";
import { convertWebMBlobToWav } from "../lib/audioUtils";

function useAudioDownload() {
  const activeRecordingRef = useRef<{
    recorder: MediaRecorder;
    chunks: Blob[];
  } | null>(null);
  const lastStartedChunksRef = useRef<Blob[]>([]);
  const startIdRef = useRef(0);

  /**
   * Starts recording by combining the provided remote stream with
   * the microphone audio.
   * @param remoteStream - The remote MediaStream (e.g., from the audio element).
   */
  const startRecording = async (remoteStream: MediaStream) => {
    const startId = ++startIdRef.current;
    let micStream: MediaStream;
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      console.error("Error getting microphone stream:", err);
      // Fallback to an empty MediaStream if microphone access fails.
      micStream = new MediaStream();
    }

    // A disconnect or newer start can supersede a pending microphone request.
    if (startId !== startIdRef.current) {
      micStream.getTracks().forEach((track) => track.stop());
      return;
    }

    // Create an AudioContext to merge the streams.
    const audioContext = new AudioContext();
    const destination = audioContext.createMediaStreamDestination();

    // Connect the remote audio stream.
    try {
      const remoteSource = audioContext.createMediaStreamSource(remoteStream);
      remoteSource.connect(destination);
    } catch (err) {
      console.error("Error connecting remote stream to the audio context:", err);
    }

    // Connect the microphone audio stream.
    try {
      const micSource = audioContext.createMediaStreamSource(micStream);
      micSource.connect(destination);
    } catch (err) {
      console.error("Error connecting microphone stream to the audio context:", err);
    }

    const options = { mimeType: "audio/webm" };
    try {
      const recorder = new MediaRecorder(destination.stream, options);
      const chunks: Blob[] = [];
      const recording = { recorder, chunks };

      // Startup can fail asynchronously before the browser fires "start".
      recorder.onstart = () => {
        if (activeRecordingRef.current === recording) {
          lastStartedChunksRef.current = chunks;
        }
      };
      // Final chunks can arrive after another recorder has started.
      recorder.ondataavailable = ({ data }) => {
        if (data.size > 0) chunks.push(data);
      };
      recorder.onstop = () => {
        if (activeRecordingRef.current === recording) {
          activeRecordingRef.current = null;
        }
      };
      recorder.start();
      activeRecordingRef.current = recording;
    } catch (err) {
      console.error("Error starting MediaRecorder with combined stream:", err);
    }
  };

  /**
   * Stops the MediaRecorder, if active.
   */
  const stopRecording = () => {
    startIdRef.current++;
    const recorder = activeRecordingRef.current?.recorder;
    if (recorder && recorder.state !== "inactive") {
      // Request any final data before stopping.
      recorder.requestData();
      recorder.stop();
    }
  };

  /**
   * Initiates download of the recording after converting from WebM to WAV.
   * If the recorder is still active, we request its latest data before downloading.
   */
  const downloadRecording = async () => {
    // Stay with the selected recording while waiting for its latest chunk.
    const active = activeRecordingRef.current;
    const chunks = active?.chunks ?? lastStartedChunksRef.current;
    if (active?.recorder.state === "recording") {
      active.recorder.requestData();
      // Allow a short delay for ondataavailable to fire.
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    if (chunks.length === 0) {
      console.warn("No recorded chunks found to download.");
      return;
    }

    // Combine the recorded chunks into a single WebM blob.
    const webmBlob = new Blob(chunks, { type: "audio/webm" });

    try {
      // Convert the WebM blob into a WAV blob.
      const wavBlob = await convertWebMBlobToWav(webmBlob);
      const url = URL.createObjectURL(wavBlob);

      // Generate a formatted datetime string (replace characters not allowed in filenames).
      const now = new Date().toISOString().replace(/[:.]/g, "-");

      // Create an invisible anchor element and trigger the download.
      const a = document.createElement("a");
      a.style.display = "none";
      a.href = url;
      a.download = `realtime_agents_audio_${now}.wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);

      // Clean up the blob URL after a short delay.
      setTimeout(() => URL.revokeObjectURL(url), 100);
    } catch (err) {
      console.error("Error converting recording to WAV:", err);
    }
  };

  return { startRecording, stopRecording, downloadRecording };
}

export default useAudioDownload;
