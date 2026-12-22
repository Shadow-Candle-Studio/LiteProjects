import { jsdelivrUrl } from '../Meme/CdnConfig';

/**
 * Records real live gameplay footage of the Cocos WebGL canvas during Level Mode
 * using the browser's native MediaRecorder API (`canvas.captureStream`).
 *
 * - When the player wins Stage N, the recorded WebM clip is saved for that stage
 *   so tapping "▶" on LevelsScene plays the REAL winning gameplay footage inside
 *   the floating mini-video window.
 * - Also supports pre-recorded real `.mp4` clips hosted in `cdn/replays/stage_{id}.mp4`.
 * - Safely no-ops on platforms without DOM/MediaRecorder (e.g. native Android JSB).
 */
export class StageReplayRecorder {
    private static _clips = new Map<number, string>();
    private static _recorder: MediaRecorder | null = null;
    private static _chunks: Blob[] = [];
    private static _recordingStageId: number = -1;
    private static _saveOnStop: boolean = false;

    /** Return the recorded real footage URL for `stageId`, if recorded this session. */
    public static getRecordedUrl(stageId: number): string | null {
        return StageReplayRecorder._clips.get(stageId) ?? null;
    }

    /** Optional CDN URL for pre-recorded real gameplay footage (`cdn/replays/stage_{id}.mp4`). */
    public static getCdnVideoUrl(stageId: number): string {
        return jsdelivrUrl(`cdn/replays/stage_${stageId}.mp4`);
    }

    /** Start recording the live game canvas for `stageId`. */
    public static startRecording(stageId: number): void {
        StageReplayRecorder.stopRecording(false);
        if (typeof document === 'undefined' || typeof MediaRecorder === 'undefined') return;

        const canvas = document.getElementById('GameCanvas') as HTMLCanvasElement | null
            ?? document.querySelector('canvas');
        if (!canvas || typeof canvas.captureStream !== 'function') return;

        try {
            const stream = canvas.captureStream(24);
            const mimeCandidates = [
                'video/webm;codecs=vp9',
                'video/webm;codecs=vp8',
                'video/webm',
                'video/mp4',
            ];
            let mimeType = '';
            for (const m of mimeCandidates) {
                if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m)) {
                    mimeType = m;
                    break;
                }
            }

            const rec = mimeType
                ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 900_000 })
                : new MediaRecorder(stream);

            StageReplayRecorder._chunks = [];
            StageReplayRecorder._recordingStageId = stageId;
            StageReplayRecorder._saveOnStop = false;

            rec.ondataavailable = (ev: BlobEvent) => {
                if (ev.data && ev.data.size > 0) {
                    StageReplayRecorder._chunks.push(ev.data);
                }
            };

            rec.onstop = () => {
                const save = StageReplayRecorder._saveOnStop;
                const id = StageReplayRecorder._recordingStageId;
                const chunks = StageReplayRecorder._chunks;
                StageReplayRecorder._chunks = [];
                StageReplayRecorder._recorder = null;
                StageReplayRecorder._recordingStageId = -1;
                StageReplayRecorder._saveOnStop = false;

                if (!save || id < 1 || chunks.length === 0) return;
                const blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' });
                if (blob.size < 2000) return;
                const prev = StageReplayRecorder._clips.get(id);
                if (prev) {
                    try { URL.revokeObjectURL(prev); } catch { /* ignore */ }
                }
                StageReplayRecorder._clips.set(id, URL.createObjectURL(blob));
            };

            rec.start(500);
            StageReplayRecorder._recorder = rec;
        } catch (err) {
            console.warn('[StageReplayRecorder] start failed:', err);
            StageReplayRecorder._recorder = null;
        }
    }

    /** Stop recording. Pass `save = true` on stage win to keep the winning footage. */
    public static stopRecording(save: boolean): void {
        const rec = StageReplayRecorder._recorder;
        if (!rec) return;
        StageReplayRecorder._saveOnStop = save;
        try {
            if (rec.state !== 'inactive') rec.stop();
        } catch {
            StageReplayRecorder._recorder = null;
        }
    }
}
