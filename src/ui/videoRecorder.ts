// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// RECORDS THE CAMERA VIEW to a local video file: each presented frame,
// the mirrored camera preview is composited (letterboxed exactly like the
// CSS preview) with the live VALVE CROP inset (the capture region, at its
// on-screen bottom-right corner) into one recording canvas. Tracking
// drawings and the pose box are deliberately excluded. The canvas
// captureStream feeds a MediaRecorder; stopping downloads the clip.
// RECORDS WITH SOUND when a microphone stream is handed to start() (the
// pitch detector's mic): the first audio track is CLONED into the
// recording stream — stopping the take stops the clone and never the
// shared microphone, which keeps feeding pitch detection. ENTIRELY
// ON-DEVICE, like the tracking itself: the recording becomes a local
// browser download and is never uploaded anywhere. capture() must run
// in the SAME task as scene.render() (main.ts runs the record stage
// right after the render stage), so the WebGL canvas still holds the
// frame when it is composited.

const RECORD_FPS = 30;
// Chunks are gathered periodically so a long take never buffers as one
// monolithic blob inside the recorder.
const CHUNK_MS = 1000;
const MIME_CANDIDATES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4',
];
// With a microphone track aboard, the codec string names the audio
// codec too, so the recorder encodes the sound rather than dropping it.
const MIME_CANDIDATES_WITH_AUDIO = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4',
];
// The valve-crop inset is composited where the CSS places it on screen:
// a square of this CSS size at this margin off the bottom-right corner
// (matching #valveCrop in style.css), scaled by the recording's pixel
// ratio, with a faint border matching the on-screen one.
const VALVE_INSET_CSS_PIXELS = 160;
const VALVE_INSET_MARGIN_CSS_PIXELS = 12;
const VALVE_INSET_BORDER = 'rgba(232, 236, 244, 0.35)';

export class VideoRecorder {
  private canvas = document.createElement('canvas');
  private context = this.canvas.getContext('2d');
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];

  constructor(
    private video: HTMLVideoElement,
    private renderCanvas: HTMLCanvasElement,
    private valveCrop: HTMLCanvasElement,
  ) {}

  get recording(): boolean {
    return this.recorder !== null;
  }

  // Starts a take at the render canvas's current pixel size, fixed for the
  // whole recording (captureStream dislikes mid-stream resizes; a resized
  // window simply scales into the frame). `audio` is an optional
  // microphone stream whose first audio track is cloned into the take —
  // sound rides the clip, the shared mic stays untouched. False when
  // the browser cannot record.
  start(audio: MediaStream | null = null): boolean {
    if (this.recorder) return true;
    if (!this.context || typeof MediaRecorder === 'undefined') return false;
    this.canvas.width = Math.max(2, this.renderCanvas.width);
    this.canvas.height = Math.max(2, this.renderCanvas.height);
    const audioTrack = audio?.getAudioTracks()[0] ?? null;
    const mimeType = (audioTrack ? MIME_CANDIDATES_WITH_AUDIO : MIME_CANDIDATES)
      .find(candidate => MediaRecorder.isTypeSupported(candidate));
    let recorder: MediaRecorder;
    try {
      const stream = this.canvas.captureStream(RECORD_FPS);
      if (audioTrack) stream.addTrack(audioTrack.clone());
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    } catch {
      return false;
    }
    this.chunks = [];
    recorder.addEventListener('dataavailable', event => {
      if (event.data.size > 0) this.chunks.push(event.data);
    });
    recorder.addEventListener('stop', () => this.download());
    recorder.start(CHUNK_MS);
    this.recorder = recorder;
    return true;
  }

  // Stops the take; the recorder's stop event downloads the clip once the
  // last chunk lands.
  stop(): void {
    const recorder = this.recorder;
    if (!recorder) return;
    this.recorder = null;
    if (recorder.state !== 'inactive') recorder.stop();
    recorder.stream.getTracks().forEach(track => track.stop());
  }

  // Composites one presented frame: black letterbox bars, the MIRRORED
  // video in its object-fit: contain rect (matching the CSS preview),
  // and the live valve-crop inset — the capture region — at its
  // on-screen corner. Tracking overlays are never composited.
  capture(): void {
    const context = this.context;
    if (!this.recorder || !context) return;
    const width = this.canvas.width;
    const height = this.canvas.height;
    context.fillStyle = '#000';
    context.fillRect(0, 0, width, height);
    if (this.video.videoWidth > 0 && this.video.videoHeight > 0) {
      const videoAspect = this.video.videoWidth / this.video.videoHeight;
      const wide = width / height >= videoAspect;
      const drawWidth = wide ? height * videoAspect : width;
      const drawHeight = wide ? height : width / videoAspect;
      const left = (width - drawWidth) / 2;
      const top = (height - drawHeight) / 2;
      context.save();
      context.translate(left + drawWidth, top);
      context.scale(-1, 1);
      context.drawImage(this.video, 0, 0, drawWidth, drawHeight);
      context.restore();
    }
    // The capture region rides along in the clip exactly while the inset
    // is live on screen.
    if (this.valveCrop.classList.contains('live') &&
        this.valveCrop.width > 0 && this.valveCrop.height > 0) {
      const scale = this.renderCanvas.clientWidth > 0
        ? width / this.renderCanvas.clientWidth : 1;
      const side = VALVE_INSET_CSS_PIXELS * scale;
      const margin = VALVE_INSET_MARGIN_CSS_PIXELS * scale;
      const insetLeft = width - margin - side;
      const insetTop = height - margin - side;
      context.drawImage(this.valveCrop, insetLeft, insetTop, side, side);
      context.strokeStyle = VALVE_INSET_BORDER;
      context.lineWidth = Math.max(1, scale);
      context.strokeRect(insetLeft, insetTop, side, side);
    }
  }

  // Hands the finished take to the browser as a local download.
  private download(): void {
    const first = this.chunks[0];
    if (!first) return;
    const type = first.type || 'video/webm';
    const blob = new Blob(this.chunks, { type });
    this.chunks = [];
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    anchor.download =
      `body-tracking-${stamp}.${type.includes('mp4') ? 'mp4' : 'webm'}`;
    anchor.click();
    // Let the download begin before the object URL dies.
    setTimeout(() => URL.revokeObjectURL(anchor.href), 10_000);
  }
}
